"""FastAPI local IPC/HTTP backend for OpenOLS Studio."""

from __future__ import annotations

import base64
import csv
import io
import json
import sys
import uuid
from pathlib import Path
from typing import Literal, Optional

import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, Query, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from .binary_io import (
    DTYPE_SPECS,
    apply_compare_patch,
    apply_math_to_map,
    build_map_payload,
    compare_buffers_detailed,
    export_intel_hex,
    export_motorola_srec,
    find_difference_ranges,
    identify_ecu,
    read_values_1d,
    search_firmware,
    write_raw_matrix_to_buffer,
)
from .checksums import fix_all_checksums, verify_all_checksums
from .checksum_presets import (
    ChecksumPreset,
    get_all_presets,
    get_preset_by_id,
    preset_to_custom_range,
)
from .definitions import (
    export_mappack_csv,
    export_mappack_json,
    export_mappack_kp,
    export_xdf,
    import_definitions_from_bytes,
)
from .demo_generator import build_demo_edc15_bundle
from .map_scanner import scan_firmware_maps
from .models import (
    BatchMathRequest,
    BatchMapMathTarget,
    BatchMathResult,
    ByteOrder,
    ChecksumBlockResult,
    CustomChecksumRange,
    DataType,
    DetailedDiffZone,
    FirmwareVersionInfo,
    MapCopyValuesRequest,
    MapDataPayload,
    MapDefinition,
    MapUpdateRequest,
    MathOperationRequest,
    ProjectSummary,
    SearchHit,
)
from .project_store import LoadedProject, ProjectStore
from .scripts_engine import (
    ScriptApplicability,
    ScriptStore,
    WinOlsScript,
    build_script_from_project,
    check_script_applicability,
    collect_script_candidates,
    execute_script_on_project,
)
from .pro_tools import (
    FUNKTIONSRAHMEN_DB,
    OLS_PLUGINS_CATALOG,
    DataAreaBlock,
    DtcTableScanResult,
    FileProtectionStatus,
    FunktionsrahmenItem,
    OlsPluginInfo,
    ParallelMapCandidate,
    PercentMapCandidate,
    analyze_flash_data_areas,
    apply_file_protection,
    auto_detect_damos_offset,
    find_parallel_maps,
    inspect_file_protection,
    scan_dtc_tables,
    scan_percent_maps_without_damos,
    toggle_dtc_codes,
    translate_maps_de_to_ru,
)

if getattr(sys, "frozen", False):
    WORKSPACE_DIR = Path(sys.executable).resolve().parent / "workspace_data"
else:
    WORKSPACE_DIR = Path(__file__).resolve().parent.parent / "workspace_data"
SAMPLES_DIR = WORKSPACE_DIR / "samples"
store = ProjectStore(WORKSPACE_DIR / "projects")
script_store = ScriptStore(WORKSPACE_DIR / "scripts")

app = FastAPI(
    title="OpenOLS Studio Core Engine",
    version="1.0.0",
    description="Universal ECU Firmware Calibration, A2L/Damos/XDF Parser, Smart Map Scanner & Checksum Engine",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _require_project(project_id: str) -> LoadedProject:
    proj = store.get_project(project_id)
    if proj is None:
        raise HTTPException(status_code=404, detail=f"Проект '{project_id}' не найден.")
    return proj


def _ensure_editable_version(proj: LoadedProject) -> None:
    if proj.active_version_id == "ori":
        raise HTTPException(
            status_code=400,
            detail="Эталонная стоковая версия ORI защищена от записи. Переключитесь на рабочую версию (например, Stage 1) или создайте новую.",
        )


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------
class ActiveVersionRequest(BaseModel):
    version_id: str


class WriteBytesRequest(BaseModel):
    address: int
    data_type: DataType = DataType.U16
    byte_order: ByteOrder = ByteOrder.LOHI
    values: list[float]
    version_id: Optional[str] = None


class ScanRequest(BaseModel):
    byte_order: Optional[ByteOrder] = None
    include_headerless: bool = True
    link_duplicates: bool = True
    replace_scanner_maps: bool = True


class DeltaTransferRequest(BaseModel):
    source_version_id: str
    start_address: int = 0
    end_address: Optional[int] = None
    mode: Literal["absolute_diff", "overwrite"] = "absolute_diff"


class ComparePatchRequest(BaseModel):
    compare_project_id: Optional[str] = None
    compare_version_id: str = "ori"
    compare_offset: int = 0
    start_address: int
    end_address: int
    mode: Literal["copy_b_to_a", "restore_ori", "delta_b_minus_ori", "percent_b_vs_ori"] = "copy_b_to_a"
    data_type: DataType = DataType.U16
    byte_order: ByteOrder = ByteOrder.LOHI


class FirmwareSearchRequest(BaseModel):
    query: str
    mode: Literal["dtc", "values", "hex", "ascii"] = "dtc"
    data_type: DataType = DataType.U16
    byte_order: ByteOrder = ByteOrder.LOHI
    max_hits: int = 200
    skip_bytes: int = 0


class DtcToggleRequest(BaseModel):
    codes: list[str] = Field(default_factory=list)
    enable: bool = False
    create_tree_maps: bool = False


class ParallelLinkRequest(BaseModel):
    addresses: list[int] = Field(default_factory=list)
    spawn_separate_maps: bool = False


class ProtectionUpdateRequest(BaseModel):
    enable_noread: bool = True
    watermark: str = ""


class TransferMappackRequest(BaseModel):
    donor_project_id: str
    auto_offset: bool = True
    manual_offset: int = 0


class CreateCustomChecksumRequest(BaseModel):
    name: str
    algorithm: Literal["sum8", "sum16", "sum32", "xor16", "crc16", "crc32"] = "sum32"
    byte_order: ByteOrder = ByteOrder.LOHI
    start_address: int
    end_address: int
    checksum_address: int
    complement: Literal["none", "ones", "twos"] = "none"


class CreateMapFromSelectionRequest(BaseModel):
    name: str
    category: str = "User Maps"
    unit: str = ""
    address: int
    rows: int = 1
    cols: int = 16
    data_type: DataType = DataType.U16
    byte_order: ByteOrder = ByteOrder.LOHI
    factor: float = 1.0
    offset: float = 0.0
    precision: int = 2


# ---------------------------------------------------------------------------
# System & Projects Endpoints
# ---------------------------------------------------------------------------
@app.get("/api/health")
def health_check() -> dict[str, object]:
    return {
        "status": "ok",
        "engine": "OpenOLS Studio Python+NumPy Core",
        "samples_dir": str(SAMPLES_DIR),
        "projects_count": len(store.list_projects()),
    }


@app.get("/api/projects", response_model=list[ProjectSummary])
def list_projects() -> list[ProjectSummary]:
    return store.list_projects()


@app.get("/api/projects-export")
def export_projects_catalog(fmt: Literal["csv", "json"] = Query("csv")) -> Response:
    """WinOLS 5.97 feature: Project > Open > Export project list as CSV or JSON."""
    items = store.list_projects()
    if fmt == "json":
        payload = json.dumps([p.model_dump() for p in items], indent=2, ensure_ascii=False).encode("utf-8")
        return Response(
            content=payload,
            media_type="application/json",
            headers={"Content-Disposition": 'attachment; filename="openols_projects.json"'},
        )
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        ["id", "name", "ecu_brand", "ecu_family", "hw_number", "sw_number", "part_number", "file_size", "maps_count", "versions_count", "updated_at"]
    )
    for p in items:
        writer.writerow(
            [
                p.id,
                p.name,
                p.ecu_info.ecu_brand,
                p.ecu_info.ecu_family,
                p.ecu_info.hw_number,
                p.ecu_info.sw_number,
                p.ecu_info.part_number,
                p.ecu_info.file_size,
                p.maps_count,
                len(p.versions),
                p.updated_at,
            ]
        )
    return Response(
        content=buf.getvalue().encode("utf-8-sig"),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="openols_projects.csv"'},
    )


@app.post("/api/projects", response_model=ProjectSummary)
async def create_project_from_upload(
    file: UploadFile = File(...),
    name: str = Form(""),
    auto_scan: bool = Form(True),
) -> ProjectSummary:
    raw = await file.read()
    fname = file.filename or "firmware.bin"
    try:
        proj = store.create_project(name=name or fname, raw_file_bytes=raw, filename=fname)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if auto_scan:
        proj.maps = scan_firmware_maps(
            proj.ori_buffer,
            byte_order=proj.ecu_info.suggested_byte_order,
            include_headerless=True,
            link_duplicates=True,
        )
        proj.save_metadata()
    return proj.summary()


@app.post("/api/projects/demo", response_model=ProjectSummary)
def create_demo_project(load_a2l_definitions: bool = Query(True)) -> ProjectSummary:
    """Create a ready-to-tune Bosch EDC15C2 2.0 HDi project + write sample .bin/.a2l/.xdf to disk."""
    fw_bytes, a2l_maps, _, _ = build_demo_edc15_bundle(SAMPLES_DIR)
    proj = store.create_project(
        name="Citroen Xantia 2.0 HDi ACTIVA (Bosch EDC15C2 — 0281010590 / 353528)",
        raw_file_bytes=fw_bytes,
        filename="Citroen_Xantia_2.0HDi_EDC15C2_0281010590_353528.bin",
    )
    if load_a2l_definitions:
        proj.maps = a2l_maps
    else:
        proj.maps = scan_firmware_maps(proj.ori_buffer, byte_order=ByteOrder.LOHI)

    # Pre-create a second demonstration Stage 1 Tuned preview version alongside clean working version
    stage1_preview = store.create_version(
        proj.id,
        name="Stage 1 Preview (~140 HP / +18% IQ & Boost)",
        description="Демонстрационная калибровка: подняты Torque Limiter, Smoke MAF, Driver Wish и Target Boost для наглядного сравнения ORI vs MOD в 2D/3D",
        source_version_id="ori",
    )
    # Apply gentle realistic tune to Stage 1 Preview so user immediately sees 2D/3D diffs & Checksum alert!
    preview_buf = proj.buffers[stage1_preview.id]
    for m in proj.maps:
        if "Torque Limiter" in m.name:
            apply_math_to_map(
                preview_buf,
                proj.ori_buffer,
                m,
                MathOperationRequest(
                    operation="percent",
                    value=18.0,
                    cells=[(r, c) for r in range(m.rows) for c in range(4, min(m.cols, 16))],
                    sync_duplicates=True,
                ),
            )
        elif "Smoke Limiter" in m.name:
            apply_math_to_map(
                preview_buf,
                proj.ori_buffer,
                m,
                MathOperationRequest(
                    operation="percent",
                    value=15.0,
                    cells=[(r, c) for r in range(2, m.rows) for c in range(4, m.cols)],
                    sync_duplicates=True,
                ),
            )
        elif "Target Boost" in m.name:
            apply_math_to_map(
                preview_buf,
                proj.ori_buffer,
                m,
                MathOperationRequest(
                    operation="add",
                    value=180.0,
                    cells=[(r, c) for r in range(3, 14) for c in range(8, m.cols)],
                    sync_duplicates=True,
                ),
            )
        elif "SVBL" in m.name:
            apply_math_to_map(
                preview_buf,
                proj.ori_buffer,
                m,
                MathOperationRequest(operation="set", value=2500.0, cells=[(0, 0)], sync_duplicates=True),
            )
    proj.flush_version_binary(stage1_preview.id)
    return proj.summary()


@app.get("/api/projects/{project_id}", response_model=ProjectSummary)
def get_project(project_id: str) -> ProjectSummary:
    return _require_project(project_id).summary()


@app.delete("/api/projects/{project_id}")
def delete_project(project_id: str) -> dict[str, bool]:
    deleted = store.delete_project(project_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Проект не найден")
    return {"deleted": True}


# ---------------------------------------------------------------------------
# Version Management & Comparison / Delta Transfer
# ---------------------------------------------------------------------------
@app.post("/api/projects/{project_id}/versions", response_model=FirmwareVersionInfo)
async def create_project_version(
    project_id: str,
    name: str = Form("New Mod Version"),
    description: str = Form(""),
    source_version_id: str = Form("ori"),
    file: Optional[UploadFile] = File(None),
) -> FirmwareVersionInfo:
    _require_project(project_id)
    imp_bytes: Optional[bytes] = None
    imp_name = ""
    if file is not None:
        imp_bytes = await file.read()
        imp_name = file.filename or "imported.bin"
    return store.create_version(
        project_id=project_id,
        name=name,
        description=description,
        source_version_id=source_version_id,
        imported_bytes=imp_bytes,
        imported_filename=imp_name,
    )


@app.post("/api/projects/{project_id}/active-version", response_model=ProjectSummary)
def switch_active_version(project_id: str, req: ActiveVersionRequest) -> ProjectSummary:
    proj = _require_project(project_id)
    if req.version_id not in proj.buffers:
        raise HTTPException(status_code=404, detail=f"Версия '{req.version_id}' не найдена")
    proj.active_version_id = req.version_id
    proj.save_metadata()
    return proj.summary()


@app.post("/api/projects/{project_id}/delta-transfer", response_model=ProjectSummary)
def transfer_version_deltas(project_id: str, req: DeltaTransferRequest) -> ProjectSummary:
    """Transfer byte/word differences (`source - ORI`) into the active working version."""
    proj = _require_project(project_id)
    _ensure_editable_version(proj)
    if req.source_version_id not in proj.buffers:
        raise HTTPException(status_code=404, detail="Исходная версия не найдена")

    proj.push_undo_snapshot()
    src = proj.buffers[req.source_version_id]
    ori = proj.ori_buffer
    dst = proj.active_buffer

    n = min(len(src), len(ori), len(dst))
    start = max(0, min(n, req.start_address))
    end = n if req.end_address is None else max(start, min(n, req.end_address))

    if req.mode == "overwrite":
        dst[start:end] = src[start:end]
    else:
        src_arr = np.frombuffer(src[start:end], dtype=np.uint8).astype(np.int16)
        ori_arr = np.frombuffer(ori[start:end], dtype=np.uint8).astype(np.int16)
        dst_arr = np.frombuffer(dst[start:end], dtype=np.uint8).astype(np.int16)
        merged = np.clip(dst_arr + (src_arr - ori_arr), 0, 255).astype(np.uint8)
        dst[start:end] = merged.tobytes()

    proj.flush_version_binary()
    return proj.summary()


@app.post("/api/projects/{project_id}/undo", response_model=ProjectSummary)
def undo_project_edit(project_id: str) -> ProjectSummary:
    proj = _require_project(project_id)
    if not proj.undo():
        raise HTTPException(status_code=400, detail="Нет действий для отмены в активной версии.")
    return proj.summary()


@app.post("/api/projects/{project_id}/redo", response_model=ProjectSummary)
def redo_project_edit(project_id: str) -> ProjectSummary:
    proj = _require_project(project_id)
    if not proj.redo():
        raise HTTPException(status_code=400, detail="Нет отменённых действий для возврата.")
    return proj.summary()


def _resolve_compare_buffers(
    proj: LoadedProject, compare_project_id: Optional[str], compare_version_id: str
) -> tuple[bytes, bytes]:
    cmp_proj = _require_project(compare_project_id) if compare_project_id else proj
    if compare_version_id not in cmp_proj.buffers:
        raise HTTPException(status_code=404, detail=f"Версия '{compare_version_id}' не найдена.")
    return bytes(cmp_proj.buffers[compare_version_id]), cmp_proj.ori_buffer


# ---------------------------------------------------------------------------
# Binary Hex/Table Slice, Direct Editing & Diffs
# ---------------------------------------------------------------------------
@app.get("/api/projects/{project_id}/binary-slice")
def get_binary_slice(
    project_id: str,
    offset: int = Query(0, ge=0),
    length: int = Query(4096, ge=1, le=262144),
    version_id: Optional[str] = Query(None),
    compare_version_id: str = Query("ori"),
    compare_project_id: Optional[str] = Query(None),
    compare_offset: int = Query(0),
) -> dict[str, object]:
    """Return base64-encoded raw slices of specified/active version and any compare firmware/version."""
    proj = _require_project(project_id)
    target_vid = version_id or proj.active_version_id
    if target_vid not in proj.buffers:
        raise HTTPException(status_code=404, detail=f"Версия '{target_vid}' не найдена.")
    active_buf = proj.buffers[target_vid]
    cmp_buf, _ = _resolve_compare_buffers(proj, compare_project_id, compare_version_id)

    total_size = len(active_buf)
    safe_off = min(offset, total_size)
    safe_end = min(total_size, safe_off + length)

    act_slice = bytes(active_buf[safe_off:safe_end])
    cmp_start = safe_off + compare_offset
    cmp_end = cmp_start + len(act_slice)
    if cmp_end <= 0 or cmp_start >= len(cmp_buf):
        cmp_slice = b""
    else:
        pad_left = b"\xff" * max(0, -cmp_start)
        raw_part = cmp_buf[max(0, cmp_start) : min(len(cmp_buf), cmp_end)]
        pad_right = b"\xff" * max(0, len(act_slice) - len(pad_left) - len(raw_part))
        cmp_slice = pad_left + raw_part + pad_right

    return {
        "offset": safe_off,
        "length": len(act_slice),
        "total_size": total_size,
        "compare_total_size": len(cmp_buf),
        "active_version_id": target_vid,
        "compare_version_id": compare_version_id,
        "active_b64": base64.b64encode(act_slice).decode("ascii"),
        "compare_b64": base64.b64encode(cmp_slice).decode("ascii"),
    }


@app.post("/api/projects/{project_id}/write-bytes")
def write_direct_values(project_id: str, req: WriteBytesRequest) -> dict[str, object]:
    """Edit values directly from any MDI Hex/Table or 2D window in any DataType & ByteOrder."""
    proj = _require_project(project_id)
    target_vid = req.version_id or proj.active_version_id
    if target_vid == "ori":
        raise HTTPException(
            status_code=400,
            detail="Эталонная стоковая версия ORI защищена от записи.",
        )
    if target_vid not in proj.buffers:
        raise HTTPException(status_code=404, detail=f"Версия '{target_vid}' не найдена.")

    np_dt, elem_size, min_raw, max_raw, is_int = DTYPE_SPECS[(req.data_type, req.byte_order)]
    byte_len = len(req.values) * elem_size
    buf = proj.buffers[target_vid]
    if req.address < 0 or req.address + byte_len > len(buf):
        raise HTTPException(status_code=400, detail="Диапазон записи выходит за границы прошивки.")

    arr = np.array(req.values, dtype=np.float64)
    arr = np.clip(arr, min_raw, max_raw)
    if is_int:
        arr = np.rint(arr)
    encoded = arr.astype(np_dt).tobytes()
    proj.push_undo_snapshot(target_vid)
    buf[req.address : req.address + byte_len] = encoded
    proj.flush_version_binary(target_vid)
    return {"written_bytes": byte_len, "modified_bytes_total": proj.summary().versions[-1].modified_bytes_count}


@app.get("/api/projects/{project_id}/diffs")
def get_project_diffs(
    project_id: str,
    compare_version_id: str = Query("ori"),
    max_ranges: int = Query(500, ge=1, le=5000),
) -> dict[str, object]:
    proj = _require_project(project_id)
    act = bytes(proj.active_buffer)
    cmp_b = bytes(proj.buffers.get(compare_version_id, proj.buffers["ori"]))
    ranges = find_difference_ranges(act, cmp_b, max_ranges=max_ranges)
    return {"count": len(ranges), "ranges": ranges}


@app.get("/api/projects/{project_id}/compare-summary")
def get_detailed_comparison(
    project_id: str,
    compare_version_id: str = Query("ori"),
    compare_project_id: Optional[str] = Query(None),
    compare_offset: int = Query(0),
    data_type: DataType = Query(DataType.U16),
    byte_order: ByteOrder = Query(ByteOrder.LOHI),
    max_zones: int = Query(500, ge=1, le=2000),
) -> dict[str, object]:
    proj = _require_project(project_id)
    cmp_bytes, _ = _resolve_compare_buffers(proj, compare_project_id, compare_version_id)
    changed_bytes, zones = compare_buffers_detailed(
        bytes(proj.active_buffer),
        cmp_bytes,
        proj.maps,
        compare_offset=compare_offset,
        data_type=data_type,
        byte_order=byte_order,
        max_zones=max_zones,
    )
    return {
        "total_size_a": len(proj.active_buffer),
        "total_size_b": len(cmp_bytes),
        "changed_bytes": changed_bytes,
        "zones_count": len(zones),
        "zones": [z.model_dump() for z in zones],
    }


@app.post("/api/projects/{project_id}/compare-patch", response_model=ProjectSummary)
def patch_from_comparison(project_id: str, req: ComparePatchRequest) -> ProjectSummary:
    proj = _require_project(project_id)
    _ensure_editable_version(proj)
    cmp_bytes, cmp_ori = _resolve_compare_buffers(proj, req.compare_project_id, req.compare_version_id)
    proj.push_undo_snapshot()
    try:
        apply_compare_patch(
            proj.active_buffer,
            proj.ori_buffer,
            cmp_bytes,
            cmp_ori,
            start_address=req.start_address,
            end_address=req.end_address,
            compare_offset=req.compare_offset,
            mode=req.mode,
            data_type=req.data_type,
            byte_order=req.byte_order,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    proj.flush_version_binary()
    return proj.summary()


@app.post("/api/projects/{project_id}/search", response_model=list[SearchHit])
def search_in_project_firmware(project_id: str, req: FirmwareSearchRequest) -> list[SearchHit]:
    proj = _require_project(project_id)
    try:
        return search_firmware(
            bytes(proj.active_buffer),
            proj.ori_buffer,
            proj.maps,
            query=req.query,
            mode=req.mode,
            data_type=req.data_type,
            byte_order=req.byte_order,
            max_hits=max(1, min(500, req.max_hits)),
            skip_bytes=req.skip_bytes,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# Map Definitions, Smart Scanner & A2L/Damos/XDF Import/Export
# ---------------------------------------------------------------------------
@app.get("/api/projects/{project_id}/maps", response_model=list[MapDefinition])
def list_project_maps(project_id: str) -> list[MapDefinition]:
    return _require_project(project_id).maps


@app.post("/api/projects/{project_id}/maps", response_model=MapDefinition)
def create_custom_map(project_id: str, req: CreateMapFromSelectionRequest) -> MapDefinition:
    """WinOLS `K` key workflow: define a new 1D/2D/3D map from selected Hex address & dimensions."""
    proj = _require_project(project_id)
    # Guard from WinOLS 5.98 bug: ensure 1x1 scalars never retain stale/invalid axis lengths
    dims: Literal[1, 2, 3] = 1 if (req.rows == 1 and req.cols == 1) else (2 if req.rows == 1 else 3)
    new_map = MapDefinition(
        id=f"user_{uuid.uuid4().hex[:8]}",
        name=req.name.strip() or f"User Map @ 0x{req.address:05X}",
        category=req.category.strip() or "User Maps",
        unit=req.unit,
        dimensions=dims,
        address=req.address,
        rows=max(1, req.rows),
        cols=max(1, req.cols),
        data_type=req.data_type,
        byte_order=req.byte_order,
        formula={"factor": req.factor, "offset": req.offset, "precision": req.precision},
        x_axis={"name": "Columns", "length": max(1, req.cols)},
        y_axis={"name": "Rows", "length": max(1, req.rows)},
        source="manual",
    )
    proj.maps.append(new_map)
    proj.maps.sort(key=lambda m: m.address)
    proj.save_metadata()
    return new_map


@app.put("/api/projects/{project_id}/maps/{map_id}", response_model=MapDefinition)
def update_map_definition(project_id: str, map_id: str, updated: MapDefinition) -> MapDefinition:
    proj = _require_project(project_id)
    for idx, existing in enumerate(proj.maps):
        if existing.id == map_id:
            proj.maps[idx] = updated
            proj.save_metadata()
            return updated
    raise HTTPException(status_code=404, detail="Карта не найдена")


@app.delete("/api/projects/{project_id}/maps/{map_id}")
def delete_map_definition(project_id: str, map_id: str) -> dict[str, bool]:
    proj = _require_project(project_id)
    before = len(proj.maps)
    proj.maps = [m for m in proj.maps if m.id != map_id]
    if len(proj.maps) == before:
        raise HTTPException(status_code=404, detail="Карта не найдена")
    proj.save_metadata()
    return {"deleted": True}


@app.post("/api/projects/{project_id}/scan-maps", response_model=list[MapDefinition])
def run_smart_map_scanner(project_id: str, req: ScanRequest) -> list[MapDefinition]:
    proj = _require_project(project_id)
    order = req.byte_order or proj.ecu_info.suggested_byte_order
    kept_maps = [m for m in proj.maps if not (req.replace_scanner_maps and m.source == "scanner")]
    scanned = scan_firmware_maps(
        proj.ori_buffer,
        byte_order=order,
        include_headerless=req.include_headerless,
        link_duplicates=req.link_duplicates,
        existing_maps=kept_maps,
    )
    proj.maps = sorted(kept_maps + scanned, key=lambda m: m.address)
    proj.save_metadata()
    return proj.maps


@app.post("/api/projects/{project_id}/import-definitions", response_model=list[MapDefinition])
async def import_map_definitions(
    project_id: str,
    file: UploadFile = File(...),
    address_offset: int = Form(0),
    replace_existing: bool = Form(False),
    name_prefix: str = Form(""),
    avoid_duplicates: bool = Form(True),
    ignore_axis: bool = Form(False),
    ignore_texts: bool = Form(False),
) -> list[MapDefinition]:
    proj = _require_project(project_id)
    raw = await file.read()
    fname = file.filename or "definitions.a2l"
    try:
        imported = import_definitions_from_bytes(
            raw_bytes=raw,
            filename=fname,
            firmware_len=len(proj.ori_buffer),
            base_address=proj.base_address,
            address_offset=address_offset,
            default_byte_order=proj.ecu_info.suggested_byte_order,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    prefix_clean = name_prefix.strip()
    if prefix_clean:
        for m in imported:
            if not m.name.startswith(prefix_clean):
                m.name = f"{prefix_clean}{m.name}"

    def _dup_key(m: MapDefinition) -> tuple:
        base = [m.address, m.rows, m.cols]
        if not ignore_axis:
            base.extend([m.x_axis.address, m.y_axis.address])
        if not ignore_texts:
            base.append(m.name.strip().lower())
        return tuple(base)

    if replace_existing:
        proj.maps = imported
    else:
        existing_keys = {_dup_key(m) for m in proj.maps}
        existing_addrs = {m.address for m in proj.maps}
        for m in imported:
            if avoid_duplicates:
                if ignore_axis and ignore_texts:
                    if m.address in existing_addrs:
                        continue
                elif _dup_key(m) in existing_keys:
                    continue
            existing_keys.add(_dup_key(m))
            existing_addrs.add(m.address)
            proj.maps.append(m)
        proj.maps.sort(key=lambda x: x.address)
    proj.save_metadata()
    return proj.maps


@app.get("/api/projects/{project_id}/export-definitions")
def export_map_definitions(
    project_id: str,
    fmt: Literal["kp", "csv", "xdf", "json"] = Query("kp"),
    scope: Literal["all", "modified", "selected"] = Query("all"),
    selected_ids: str = Query(""),
    include_1d: bool = Query(True),
    include_2d: bool = Query(True),
    include_3d: bool = Query(True),
    csv_cols: str = Query("address,name,id,size,comment"),
) -> Response:
    proj = _require_project(project_id)
    active_buf = proj.active_buffer
    ori_buf = proj.ori_buffer
    sel_set = {s.strip() for s in selected_ids.split(",") if s.strip()}

    filtered: list[MapDefinition] = []
    for m in proj.maps:
        if m.dimensions == 1 and not include_1d:
            continue
        if m.dimensions == 2 and not include_2d:
            continue
        if m.dimensions == 3 and not include_3d:
            continue
        if scope == "selected" and sel_set and m.id not in sel_set:
            continue
        if scope == "modified":
            elem_sz = DTYPE_SPECS[(m.data_type, m.byte_order)][1]
            byte_len = max(1, m.rows * m.cols * elem_sz)
            a0 = max(0, m.address)
            a1 = min(len(active_buf), len(ori_buf), a0 + byte_len)
            if a1 <= a0 or active_buf[a0:a1] == ori_buf[a0:a1]:
                continue
        filtered.append(m)

    sw_part = f"_{proj.ecu_info.sw_number}" if proj.ecu_info.sw_number else ""
    safe_stem = (
        "".join(c if c.isalnum() or c in "-_" else "_" for c in f"OpenOLS_{proj.name}{sw_part}")[:56]
        or "openols_mappack"
    )
    if fmt == "kp":
        payload = export_mappack_kp(filtered, project_name=proj.name, sw_number=proj.ecu_info.sw_number)
        return Response(
            content=payload,
            media_type="application/octet-stream",
            headers={"Content-Disposition": f'attachment; filename="{safe_stem}.kp"'},
        )
    if fmt == "csv":
        cols = [c.strip() for c in csv_cols.split(",") if c.strip()]
        payload = export_mappack_csv(filtered, columns=cols)
        return Response(
            content=payload,
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{safe_stem}.csv"'},
        )
    if fmt == "xdf":
        payload = export_xdf(filtered, project_name=proj.name)
        return Response(
            content=payload,
            media_type="application/xml",
            headers={"Content-Disposition": f'attachment; filename="{safe_stem}.xdf"'},
        )
    payload = export_mappack_json(filtered, project_name=proj.name)
    return Response(
        content=payload,
        media_type="application/json",
        headers={"Content-Disposition": f'attachment; filename="{safe_stem}.json"'},
    )


# ---------------------------------------------------------------------------
# Calibration Map Matrix Read / Write / Math Operations
# ---------------------------------------------------------------------------
def _find_map(proj: LoadedProject, map_id: str) -> MapDefinition:
    for m in proj.maps:
        if m.id == map_id:
            return m
    raise HTTPException(status_code=404, detail=f"Карта '{map_id}' не найдена.")


@app.get("/api/projects/{project_id}/maps/{map_id}/data", response_model=MapDataPayload)
def get_map_data(
    project_id: str,
    map_id: str,
    version_id: Optional[str] = Query(None),
) -> MapDataPayload:
    proj = _require_project(project_id)
    target_vid = version_id or proj.active_version_id
    if target_vid not in proj.buffers:
        raise HTTPException(status_code=404, detail=f"Версия '{target_vid}' не найдена.")
    m = _find_map(proj, map_id)
    return build_map_payload(bytes(proj.buffers[target_vid]), proj.ori_buffer, m)


@app.put("/api/projects/{project_id}/maps/{map_id}/data", response_model=MapDataPayload)
def update_map_data(project_id: str, map_id: str, req: MapUpdateRequest) -> MapDataPayload:
    proj = _require_project(project_id)
    _ensure_editable_version(proj)
    m = _find_map(proj, map_id)

    if req.raw_matrix is not None:
        raw_np = np.array(req.raw_matrix, dtype=np.float64)
    elif req.phys_matrix is not None:
        phys_np = np.array(req.phys_matrix, dtype=np.float64)
        raw_np = np.vectorize(m.formula.phys_to_raw)(phys_np)
    else:
        raise HTTPException(status_code=400, detail="Не передана матрица phys_matrix или raw_matrix")

    if raw_np.shape != (m.rows, m.cols):
        raise HTTPException(status_code=400, detail=f"Ожидался размер матрицы {m.rows}x{m.cols}")

    targets = [m.address] + (m.duplicate_addresses if req.sync_duplicates else [])
    proj.push_undo_snapshot()
    write_raw_matrix_to_buffer(proj.active_buffer, m, raw_np, target_addresses=targets)
    proj.flush_version_binary()
    return build_map_payload(bytes(proj.active_buffer), proj.ori_buffer, m)


@app.post("/api/projects/{project_id}/maps/{map_id}/math", response_model=MapDataPayload)
def apply_map_math(project_id: str, map_id: str, req: MathOperationRequest) -> MapDataPayload:
    proj = _require_project(project_id)
    _ensure_editable_version(proj)
    m = _find_map(proj, map_id)
    proj.push_undo_snapshot()
    apply_math_to_map(proj.active_buffer, proj.ori_buffer, m, req)
    proj.flush_version_binary()
    return build_map_payload(bytes(proj.active_buffer), proj.ori_buffer, m)


@app.post("/api/projects/{project_id}/maps/batch-math", response_model=list[BatchMathResult])
def batch_map_math(project_id: str, req: BatchMathRequest) -> list[BatchMathResult]:
    """Apply one math operation to several maps at once (WinOLS-style batch)."""
    proj = _require_project(project_id)
    _ensure_editable_version(proj)
    proj.push_undo_snapshot()
    results: list[BatchMathResult] = []
    targets = req.targets if req.targets else [BatchMapMathTarget(map_id=m.id) for m in proj.maps]
    for t in targets:
        m = _find_map(proj, t.map_id)
        merged = MathOperationRequest(
            operation=req.operation,
            value=t.value if t.value is not None else req.value,
            cells=t.cells if t.cells is not None else list(req.cells),
            sync_duplicates=req.sync_duplicates,
        )
        apply_math_to_map(proj.active_buffer, proj.ori_buffer, m, merged)
        modified = build_map_payload(bytes(proj.active_buffer), proj.ori_buffer, m).modified_cells
        results.append(BatchMathResult(map_id=m.id, modified_cells=modified, status="ok"))
    proj.flush_version_binary()
    return results


@app.post("/api/projects/{project_id}/maps/copy-values", response_model=MapDataPayload)
def copy_map_values(project_id: str, req: MapCopyValuesRequest) -> MapDataPayload:
    """Copy cell values from one map to another (overlapping region), like WinOLS copy/paste."""
    proj = _require_project(project_id)
    _ensure_editable_version(proj)
    src = _find_map(proj, req.from_map_id)
    dst = _find_map(proj, req.to_map_id)
    src_payload = build_map_payload(bytes(proj.active_buffer), proj.ori_buffer, src)
    n_rows = min(src.rows, dst.rows)
    n_cols = min(src.cols, dst.cols)
    if n_rows == 0 or n_cols == 0:
        raise HTTPException(status_code=400, detail="Карты не имеют совпадающей области для копирования")
    src_matrix = np.array(src_payload.phys_matrix[:n_rows], dtype=np.float64)[:, :n_cols]
    dst_raw = np.zeros((dst.rows, dst.cols), dtype=np.float64)
    raw_block = np.vectorize(dst.formula.phys_to_raw)(src_matrix)
    dst_raw[:n_rows, :n_cols] = raw_block
    proj.push_undo_snapshot()
    targets = [dst.address] + (dst.duplicate_addresses if req.write_physical else [])
    write_raw_matrix_to_buffer(proj.active_buffer, dst, dst_raw, target_addresses=targets)
    proj.flush_version_binary()
    return build_map_payload(bytes(proj.active_buffer), proj.ori_buffer, dst)


# ---------------------------------------------------------------------------
# Checksum Engine & Safe Firmware Export (.bin / .hex / .s19)
# ---------------------------------------------------------------------------
@app.get("/api/projects/{project_id}/checksums", response_model=list[ChecksumBlockResult])
def verify_project_checksums(project_id: str) -> list[ChecksumBlockResult]:
    proj = _require_project(project_id)
    return verify_all_checksums(bytes(proj.active_buffer), proj.ori_buffer, proj.custom_checksums)


@app.post("/api/projects/{project_id}/checksums/fix", response_model=list[ChecksumBlockResult])
def fix_project_checksums(project_id: str) -> list[ChecksumBlockResult]:
    proj = _require_project(project_id)
    _ensure_editable_version(proj)
    proj.push_undo_snapshot()
    res = fix_all_checksums(proj.active_buffer, proj.ori_buffer, proj.custom_checksums)
    proj.flush_version_binary()
    return res


@app.post("/api/projects/{project_id}/checksums/custom", response_model=list[ChecksumBlockResult])
def add_custom_checksum_range(project_id: str, req: CreateCustomChecksumRequest) -> list[ChecksumBlockResult]:
    proj = _require_project(project_id)
    cfg = CustomChecksumRange(
        id=f"cs_{uuid.uuid4().hex[:8]}",
        name=req.name.strip() or f"Custom {req.algorithm.upper()}",
        algorithm=req.algorithm,
        byte_order=req.byte_order,
        start_address=req.start_address,
        end_address=req.end_address,
        checksum_address=req.checksum_address,
        complement=req.complement,
    )
    proj.custom_checksums.append(cfg)
    proj.save_metadata()
    return verify_all_checksums(bytes(proj.active_buffer), proj.ori_buffer, proj.custom_checksums)


@app.delete("/api/projects/{project_id}/checksums/custom/{cs_id}", response_model=list[ChecksumBlockResult])
def remove_custom_checksum_range(project_id: str, cs_id: str) -> list[ChecksumBlockResult]:
    proj = _require_project(project_id)
    proj.custom_checksums = [c for c in proj.custom_checksums if c.id != cs_id]
    proj.save_metadata()
    return verify_all_checksums(bytes(proj.active_buffer), proj.ori_buffer, proj.custom_checksums)


@app.get("/api/projects/{project_id}/export")
def export_firmware_file(
    project_id: str,
    fmt: Literal["bin", "hex", "s19"] = Query("bin"),
    auto_fix_checksums: bool = Query(True),
) -> Response:
    """
    Export active firmware version in raw `.bin`, Intel `.hex`, or Motorola `.s19`
    after optional automatic checksum correction and HW/SW integrity check!
    """
    proj = _require_project(project_id)
    export_buf = bytearray(proj.active_buffer)

    if auto_fix_checksums and proj.active_version_id != "ori":
        fix_all_checksums(export_buf, proj.ori_buffer, proj.custom_checksums)
        proj.active_buffer[:] = export_buf
        proj.flush_version_binary()

    # Safety check: verify HW / SW strings were not accidentally overwritten
    ori_id = proj.ecu_info
    mod_id = identify_ecu(bytes(export_buf))
    hw_sw_ok = (ori_id.hw_number == mod_id.hw_number) and (ori_id.sw_number == mod_id.sw_number)

    raw_out = bytes(export_buf)
    if fmt == "hex":
        file_bytes = export_intel_hex(raw_out, base_address=proj.base_address)
        ext = "hex"
    elif fmt == "s19":
        file_bytes = export_motorola_srec(raw_out, base_address=proj.base_address)
        ext = "s19"
    else:
        file_bytes = raw_out
        ext = "bin"

    ver_slug = proj.active_version_id.replace(" ", "_")
    base_stem = proj.original_filename.rsplit(".", 1)[0] if "." in proj.original_filename else proj.original_filename
    out_name = f"{base_stem}_{ver_slug}.{ext}"

    return Response(
        content=file_bytes,
        media_type="application/octet-stream",
        headers={
            "Content-Disposition": f'attachment; filename="{out_name}"',
            "X-OpenOLS-HWSW-Intact": "true" if hw_sw_ok else "false",
        },
    )


# ---------------------------------------------------------------------------
# WinOLS Pro Engineering Suite: DTC Table Off, Parallel Maps, %-Hunter, Damos Offset, NOREAD
# ---------------------------------------------------------------------------
@app.get("/api/funktionsrahmen", response_model=list[FunktionsrahmenItem])
def get_funktionsrahmen_glossary() -> list[FunktionsrahmenItem]:
    return FUNKTIONSRAHMEN_DB


@app.get("/api/plugins", response_model=list[OlsPluginInfo])
def get_installed_ols_plugins() -> list[OlsPluginInfo]:
    return OLS_PLUGINS_CATALOG


@app.post("/api/projects/{project_id}/translate-damos")
def translate_project_damos_de_ru(project_id: str) -> dict[str, int]:
    proj = _require_project(project_id)
    count = translate_maps_de_to_ru(proj.maps)
    if count > 0:
        proj.save_metadata()
    return {"translated_maps": count, "total_maps": len(proj.maps)}


@app.get("/api/projects/{project_id}/data-areas", response_model=list[DataAreaBlock])
def get_project_data_areas(project_id: str) -> list[DataAreaBlock]:
    proj = _require_project(project_id)
    return analyze_flash_data_areas(proj.ori_buffer, proj.maps)


@app.get("/api/projects/{project_id}/dtc-table", response_model=DtcTableScanResult)
def get_project_dtc_table(project_id: str) -> DtcTableScanResult:
    proj = _require_project(project_id)
    return scan_dtc_tables(
        bytes(proj.active_buffer),
        proj.ori_buffer,
        proj.ecu_info.suggested_byte_order,
    )


@app.post("/api/projects/{project_id}/dtc-off", response_model=DtcTableScanResult)
def modify_project_dtc_table(project_id: str, req: DtcToggleRequest) -> DtcTableScanResult:
    proj = _require_project(project_id)
    if req.codes:
        _ensure_editable_version(proj)
        proj.push_undo_snapshot()
        try:
            res = toggle_dtc_codes(
                proj.active_buffer,
                proj.ori_buffer,
                proj.ecu_info.suggested_byte_order,
                target_codes=req.codes,
                enable=req.enable,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        proj.flush_version_binary()
    else:
        res = scan_dtc_tables(
            bytes(proj.active_buffer), proj.ori_buffer, proj.ecu_info.suggested_byte_order
        )

    if req.create_tree_maps and res.detected and res.total_codes > 0:
        existing_addrs = {m.address for m in proj.maps}
        if res.codes_table_address not in existing_addrs:
            proj.maps.append(
                MapDefinition(
                    id=f"dtc_codes_{res.codes_table_address:X}",
                    name="Map P-code (Таблица ошибок OBD)",
                    category="Diagnostics & DTC",
                    unit="hex",
                    dimensions=2,
                    address=res.codes_table_address,
                    rows=1,
                    cols=res.total_codes,
                    data_type=DataType.U16,
                    byte_order=proj.ecu_info.suggested_byte_order,
                    formula={"factor": 1.0, "offset": 0.0, "precision": 0},
                    source="manual",
                )
            )
        if res.mask_table_address is not None and res.mask_table_address not in existing_addrs:
            proj.maps.append(
                MapDefinition(
                    id=f"dtc_mask_{res.mask_table_address:X}",
                    name="DTC Mask / Switch (Маска ошибок)",
                    category="Diagnostics & DTC",
                    unit="sw",
                    dimensions=2,
                    address=res.mask_table_address,
                    rows=1,
                    cols=res.total_codes,
                    data_type=DataType.U8,
                    byte_order=proj.ecu_info.suggested_byte_order,
                    formula={"factor": 1.0, "offset": 0.0, "precision": 0},
                    source="manual",
                )
            )
        proj.maps.sort(key=lambda m: m.address)
        proj.save_metadata()
    return res


@app.post(
    "/api/projects/{project_id}/maps/{map_id}/parallel-scan",
    response_model=list[ParallelMapCandidate],
)
def scan_parallel_for_map(project_id: str, map_id: str) -> list[ParallelMapCandidate]:
    proj = _require_project(project_id)
    base_map = _find_map(proj, map_id)
    return find_parallel_maps(proj.ori_buffer, base_map)


@app.post(
    "/api/projects/{project_id}/maps/{map_id}/parallel-link",
    response_model=list[MapDefinition],
)
def link_parallel_maps(
    project_id: str, map_id: str, req: ParallelLinkRequest
) -> list[MapDefinition]:
    proj = _require_project(project_id)
    base_map = _find_map(proj, map_id)
    clean_addrs = sorted({a for a in req.addresses if 0 <= a < len(proj.ori_buffer) and a != base_map.address})
    base_map.duplicate_addresses = clean_addrs

    if req.spawn_separate_maps:
        existing_addrs = {m.address for m in proj.maps}
        grp_cat = f"Parallel: {base_map.name[:24]} ({len(clean_addrs) + 1}/{len(clean_addrs) + 1})"
        base_map.category = grp_cat
        for idx, addr in enumerate(clean_addrs):
            if addr not in existing_addrs:
                clone = base_map.model_copy(deep=True)
                clone.id = f"par_{uuid.uuid4().hex[:8]}"
                clone.name = f"{base_map.name} [Parallel #{idx + 2}]"
                clone.address = addr
                clone.duplicate_addresses = [a for a in ([base_map.address] + clean_addrs) if a != addr]
                proj.maps.append(clone)
        proj.maps.sort(key=lambda m: m.address)

    proj.save_metadata()
    return proj.maps


@app.post(
    "/api/projects/{project_id}/scan-percent-maps",
    response_model=list[PercentMapCandidate],
)
def scan_blind_percent_maps(project_id: str) -> list[PercentMapCandidate]:
    proj = _require_project(project_id)
    return scan_percent_maps_without_damos(
        proj.ori_buffer,
        byte_order=proj.ecu_info.suggested_byte_order,
        existing_maps=proj.maps,
    )


@app.get("/api/projects/{project_id}/protection", response_model=FileProtectionStatus)
def get_project_protection(project_id: str) -> FileProtectionStatus:
    proj = _require_project(project_id)
    return inspect_file_protection(bytes(proj.active_buffer))


@app.post("/api/projects/{project_id}/protection", response_model=FileProtectionStatus)
def set_project_protection(project_id: str, req: ProtectionUpdateRequest) -> FileProtectionStatus:
    proj = _require_project(project_id)
    _ensure_editable_version(proj)
    proj.push_undo_snapshot()
    try:
        res = apply_file_protection(
            proj.active_buffer,
            proj.ori_buffer,
            enable_noread=req.enable_noread,
            watermark=req.watermark,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    proj.flush_version_binary()
    return res


@app.post("/api/projects/{project_id}/transfer-mappack")
def transfer_mappack_from_donor(project_id: str, req: TransferMappackRequest) -> dict[str, object]:
    target = _require_project(project_id)
    donor = _require_project(req.donor_project_id)
    if req.auto_offset:
        det = auto_detect_damos_offset(target.ori_buffer, donor.ori_buffer)
        shift = int(det["detected_offset"])
        confidence = float(det["confidence"])
    else:
        shift = req.manual_offset
        confidence = 1.0

    existing_addrs = {m.address for m in target.maps}
    added = 0
    for dm in donor.maps:
        new_addr = dm.address + shift
        if 0 <= new_addr < len(target.ori_buffer) and new_addr not in existing_addrs:
            cloned = dm.model_copy(deep=True)
            cloned.id = f"tr_{uuid.uuid4().hex[:8]}"
            cloned.address = new_addr
            if cloned.x_axis.address is not None:
                cloned.x_axis.address = max(0, cloned.x_axis.address + shift)
            if cloned.y_axis.address is not None:
                cloned.y_axis.address = max(0, cloned.y_axis.address + shift)
            cloned.duplicate_addresses = [
                a + shift for a in dm.duplicate_addresses if 0 <= a + shift < len(target.ori_buffer)
            ]
            target.maps.append(cloned)
            existing_addrs.add(new_addr)
            added += 1

    target.maps.sort(key=lambda m: m.address)
    target.save_metadata()
    return {
        "applied_offset": shift,
        "confidence": confidence,
        "transferred_maps": added,
        "total_maps": len(target.maps),
    }


# ---------------------------------------------------------------------------
# Map Statistics & CSV Export
# ---------------------------------------------------------------------------

@app.get("/api/projects/{project_id}/maps/{map_id}/stats")
def get_map_stats(project_id: str, map_id: str) -> dict[str, object]:
    proj = _require_project(project_id)
    m = _find_map(proj, map_id)
    payload = build_map_payload(bytes(proj.active_buffer), proj.ori_buffer, m)
    phys_flat = [v for row in payload.phys_matrix for v in row]
    if not phys_flat:
        raise HTTPException(status_code=404, detail="Map has no data")
    arr = np.array(phys_flat, dtype=np.float64)
    p25 = float(np.percentile(arr, 25))
    p50 = float(np.percentile(arr, 50))
    p75 = float(np.percentile(arr, 75))
    p90 = float(np.percentile(arr, 90))
    result = {
        "map_id": m.id,
        "map_name": m.name,
        "rows": m.rows,
        "cols": m.cols,
        "count": int(len(phys_flat)),
        "min": float(arr.min()),
        "max": float(arr.max()),
        "mean": float(arr.mean()),
        "std": float(arr.std()),
        "percentiles": {"p25": p25, "p50": p50, "p75": p75, "p90": p90},
        "data_type": m.data_type,
        "byte_order": m.byte_order,
        "unit": m.unit,
    }
    return result


@app.get("/api/projects/{project_id}/maps/{map_id}/export")
def export_map_csv(
    project_id: str,
    map_id: str,
    mode: Literal["phys", "raw"] = Query("phys"),
) -> Response:
    proj = _require_project(project_id)
    m = _find_map(proj, map_id)
    payload = build_map_payload(bytes(proj.active_buffer), proj.ori_buffer, m)

    buf = io.StringIO()
    writer = csv.writer(buf)

    # Header: "Y" column + X axis values
    x_header = [""] + [f"{x:.4f}" for x in payload.x_values]
    writer.writerow(x_header)

    # Data rows: Y axis value + cell values
    for i in range(m.rows):
        y_val = payload.y_values[i] if i < len(payload.y_values) else i
        if mode == "phys":
            row_vals = [f"{payload.phys_matrix[i][j]:.4f}" if j < len(payload.phys_matrix[i]) else "" for j in range(m.cols)]
        else:
            row_vals = [f"{int(payload.raw_matrix[i][j])}" if j < len(payload.raw_matrix[i]) else "" for j in range(m.cols)]
        writer.writerow([f"{y_val:.4f}"] + row_vals)

    csv_content = buf.getvalue().encode("utf-8-sig")
    return Response(
        content=csv_content,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{m.name}.csv"'},
    )


# ---------------------------------------------------------------------------
# Checksum Preset Library
# ---------------------------------------------------------------------------

@app.get("/api/checksum-presets", response_model=list[ChecksumPreset])
def list_checksum_presets() -> list[ChecksumPreset]:
    return get_all_presets()


@app.post("/api/projects/{project_id}/checksums/preset")
def apply_checksum_preset(
    project_id: str,
    preset_id: str = Form(...),
) -> dict[str, object]:
    proj = _require_project(project_id)
    preset = get_preset_by_id(preset_id)
    if preset is None:
        raise HTTPException(status_code=404, detail=f"Preset '{preset_id}' не найден.")

    # Validate addresses against active buffer size
    buf_size = len(proj.active_buffer)
    if not (0 <= preset.start_address < buf_size and 0 <= preset.end_address <= buf_size and 0 <= preset.checksum_address < buf_size):
        raise HTTPException(status_code=400, detail="Адреса пресета выходят за пределы активного буфера.")

    cfg = preset_to_custom_range(preset)
    proj.custom_checksums.append(cfg)
    proj.save_metadata()
    res = verify_all_checksums(bytes(proj.active_buffer), proj.ori_buffer, proj.custom_checksums)
    applied = {
        "preset_id": preset.id,
        "preset_name": preset.name,
        "algorithm": preset.algorithm,
        "start_address": hex(preset.start_address),
        "end_address": hex(preset.end_address),
        "checksum_address": hex(preset.checksum_address),
        "byte_order": preset.byte_order.value,
        "applied": True,
    }
    return {"applied": applied, "checksum_results": res}




# ---------------------------------------------------------------------------
# WinOLS Scripts (.winolsskript) — Create, Check Applicability, Execute, Export/Import
# ---------------------------------------------------------------------------
class CreateScriptRequest(BaseModel):
    name: str
    description: str = ""
    selected_area_ranges: list[tuple[int, int]] = Field(default_factory=list)
    selected_map_ids: list[str] = Field(default_factory=list)
    transfer_mode: Literal["absolute", "difference", "percent"] = "absolute"
    allow_mode_override: bool = True
    transfer_map_structure: bool = False
    require_sw_match: bool = False
    require_size_match: bool = True
    max_offset_shift: int = 0
    value_tolerance_pct: float = 0.0


class ExecuteScriptRequest(BaseModel):
    new_version_name: str = ""
    mode_override: Optional[Literal["absolute", "difference", "percent"]] = None


@app.get("/api/projects/{project_id}/scripts", response_model=list[ScriptApplicability])
def list_scripts_for_project(project_id: str) -> list[ScriptApplicability]:
    proj = _require_project(project_id)
    ori_b = bytes(proj.ori_buffer)
    act_b = bytes(proj.active_buffer)
    return [
        check_script_applicability(s, ori_b, act_b, proj.ecu_info)
        for s in script_store.list_all()
    ]


@app.get("/api/projects/{project_id}/scripts/candidates")
def get_script_candidates(project_id: str) -> dict:
    proj = _require_project(project_id)
    return collect_script_candidates(bytes(proj.ori_buffer), bytes(proj.active_buffer), proj.maps)


@app.post("/api/projects/{project_id}/scripts", response_model=WinOlsScript)
def create_project_script(project_id: str, req: CreateScriptRequest) -> WinOlsScript:
    proj = _require_project(project_id)
    try:
        script = build_script_from_project(
            proj,
            name=req.name,
            description=req.description,
            selected_area_ranges=req.selected_area_ranges or None,
            selected_map_ids=req.selected_map_ids or None,
            transfer_mode=req.transfer_mode,
            allow_mode_override=req.allow_mode_override,
            transfer_map_structure=req.transfer_map_structure,
            require_sw_match=req.require_sw_match,
            require_size_match=req.require_size_match,
            max_offset_shift=req.max_offset_shift,
            value_tolerance_pct=req.value_tolerance_pct,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return script_store.save(script)


@app.post("/api/projects/{project_id}/scripts/import", response_model=WinOlsScript)
async def import_script_file(project_id: str, file: UploadFile = File(...)) -> WinOlsScript:
    _require_project(project_id)
    raw = await file.read()
    try:
        return script_store.import_bytes(raw, filename=file.filename or "imported.winolsskript")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/scripts/{script_id}/download")
def download_script_file(script_id: str) -> Response:
    script = script_store.get(script_id)
    if not script:
        raise HTTPException(status_code=404, detail="Скрипт не найден.")
    safe_name = "".join(c if c.isalnum() or c in "-_ ()" else "_" for c in script.name)[:64] or script.id
    return Response(
        content=script.model_dump_json(indent=2).encode("utf-8"),
        media_type="application/octet-stream",
        headers={"Content-Disposition": f'attachment; filename="{safe_name}.winolsskript"'},
    )


@app.delete("/api/scripts/{script_id}")
def delete_script_file(script_id: str) -> dict[str, bool]:
    if not script_store.delete(script_id):
        raise HTTPException(status_code=404, detail="Скрипт не найден.")
    return {"deleted": True}


@app.post("/api/projects/{project_id}/scripts/{script_id}/execute")
def execute_project_script(
    project_id: str,
    script_id: str,
    req: ExecuteScriptRequest,
) -> dict:
    proj = _require_project(project_id)
    script = script_store.get(script_id)
    if not script:
        raise HTTPException(status_code=404, detail="Скрипт не найден.")
    try:
        return execute_script_on_project(
            store,
            proj,
            script,
            new_version_name=req.new_version_name,
            mode_override=req.mode_override,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
