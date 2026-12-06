"""WinOLS-compatible Script (.winolsskript) creation, applicability verification, and execution engine."""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal, Optional

from pydantic import BaseModel, Field

from .binary_io import DTYPE_SPECS, find_difference_ranges
from .models import EcuIdentification, MapDefinition
from .project_store import LoadedProject, ProjectStore


class ScriptPatchArea(BaseModel):
    start: int
    length: int
    ori_hex: str
    mod_hex: str
    context_before_hex: str = ""
    context_after_hex: str = ""
    label: str = ""


class WinOlsScript(BaseModel):
    format: str = "openols-winolsskript-v1"
    id: str = Field(default_factory=lambda: uuid.uuid4().hex[:10])
    name: str
    description: str = ""
    created_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M"))
    source_project: str = ""
    ecu_brand: str = ""
    ecu_family: str = ""
    sw_number: str = ""
    file_size: int = 0
    transfer_mode: Literal["absolute", "difference", "percent"] = "absolute"
    allow_mode_override: bool = True
    transfer_map_structure: bool = False
    require_sw_match: bool = False
    require_size_match: bool = True
    max_offset_shift: int = 0
    value_tolerance_pct: float = 0.0
    areas: list[ScriptPatchArea] = Field(default_factory=list)
    maps: list[MapDefinition] = Field(default_factory=list)


class ScriptApplicability(BaseModel):
    script_id: str
    name: str
    description: str
    created_at: str
    ecu_family: str
    sw_number: str
    file_size: int
    areas_count: int
    total_bytes: int
    transfer_mode: Literal["absolute", "difference", "percent"]
    allow_mode_override: bool
    applicable: bool
    already_applied: bool = False
    matched_areas: int
    detected_shift: int = 0
    reason: str = ""


class ScriptStore:
    """Manages persistent .winolsskript files in `scripts_dir`."""

    def __init__(self, scripts_dir: Path) -> None:
        self.scripts_dir = scripts_dir
        self.scripts_dir.mkdir(parents=True, exist_ok=True)

    def _path_for(self, script_id: str) -> Path:
        return self.scripts_dir / f"{script_id}.winolsskript"

    def save(self, script: WinOlsScript) -> WinOlsScript:
        self.scripts_dir.mkdir(parents=True, exist_ok=True)
        path = self._path_for(script.id)
        path.write_text(script.model_dump_json(indent=2), encoding="utf-8")
        return script

    def get(self, script_id: str) -> Optional[WinOlsScript]:
        path = self._path_for(script_id)
        if not path.exists():
            return None
        try:
            return WinOlsScript.model_validate_json(path.read_text(encoding="utf-8"))
        except Exception:
            return None

    def list_all(self) -> list[WinOlsScript]:
        self.scripts_dir.mkdir(parents=True, exist_ok=True)
        out: list[WinOlsScript] = []
        for p in sorted(self.scripts_dir.glob("*.winolsskript"), key=lambda x: x.stat().st_mtime, reverse=True):
            try:
                out.append(WinOlsScript.model_validate_json(p.read_text(encoding="utf-8")))
            except Exception:
                continue
        return out

    def delete(self, script_id: str) -> bool:
        path = self._path_for(script_id)
        if path.exists():
            path.unlink()
            return True
        return False

    def import_bytes(self, raw: bytes, filename: str = "imported.winolsskript") -> WinOlsScript:
        try:
            text = raw.decode("utf-8-sig")
            data = json.loads(text)
            if not isinstance(data, dict) or "areas" not in data:
                raise ValueError("Файл не содержит корректной структуры OpenOLS .winolsskript.")
            data["id"] = uuid.uuid4().hex[:10]
            if not data.get("name"):
                data["name"] = Path(filename).stem
            script = WinOlsScript.model_validate(data)
            return self.save(script)
        except ValueError:
            raise
        except Exception as exc:
            raise ValueError(
                f"Не удалось прочитать скрипт '{filename}'. "
                "Поддерживаются файлы .winolsskript формата OpenOLS."
            ) from exc


def collect_script_candidates(
    ori_data: bytes,
    mod_data: bytes,
    maps: list[MapDefinition],
) -> dict:
    """List all changed hex ranges and changed maps in active version for Create Script dialog."""
    raw_ranges = find_difference_ranges(ori_data, mod_data, max_ranges=500)
    data_areas: list[dict] = []
    for idx, r in enumerate(raw_ranges):
        st, en = r["start"], r["end"]
        hit_map = next(
            (
                m.name
                for m in maps
                if m.address <= st < m.address + m.rows * m.cols * DTYPE_SPECS[(m.data_type, m.byte_order)][1]
            ),
            "",
        )
        data_areas.append(
            {
                "index": idx,
                "start": st,
                "end": en,
                "length": en - st,
                "map_name": hit_map,
            }
        )

    changed_maps: list[dict] = []
    for m in maps:
        elem_sz = DTYPE_SPECS[(m.data_type, m.byte_order)][1]
        byte_len = max(1, m.rows * m.cols * elem_sz)
        a0 = max(0, m.address)
        a1 = min(len(ori_data), len(mod_data), a0 + byte_len)
        if a1 > a0 and ori_data[a0:a1] != mod_data[a0:a1]:
            changed_maps.append(
                {
                    "id": m.id,
                    "name": m.name,
                    "address": m.address,
                    "size": f"{m.cols}x{m.rows}",
                    "byte_length": a1 - a0,
                }
            )

    return {
        "data_areas": data_areas,
        "changed_maps": changed_maps,
        "total_changed_bytes": sum(a["length"] for a in data_areas),
    }


def build_script_from_project(
    proj: LoadedProject,
    name: str,
    description: str = "",
    selected_area_ranges: Optional[list[tuple[int, int]]] = None,
    selected_map_ids: Optional[list[str]] = None,
    transfer_mode: Literal["absolute", "difference", "percent"] = "absolute",
    allow_mode_override: bool = True,
    transfer_map_structure: bool = False,
    require_sw_match: bool = False,
    require_size_match: bool = True,
    max_offset_shift: int = 0,
    value_tolerance_pct: float = 0.0,
) -> WinOlsScript:
    """Extract selected changed ranges/maps from current project into a reusable WinOlsScript."""
    ori = bytes(proj.ori_buffer)
    mod = bytes(proj.active_buffer)
    n_bytes = min(len(ori), len(mod))

    merged_spans: list[tuple[int, int, str]] = []
    if selected_area_ranges:
        for st, en in selected_area_ranges:
            a0 = max(0, min(n_bytes, st))
            a1 = max(a0, min(n_bytes, en))
            if a1 > a0:
                merged_spans.append((a0, a1, f"Area 0x{a0:06X}-0x{a1:06X}"))

    chosen_maps: list[MapDefinition] = []
    if selected_map_ids:
        id_set = set(selected_map_ids)
        for m in proj.maps:
            if m.id in id_set:
                chosen_maps.append(m)
                elem_sz = DTYPE_SPECS[(m.data_type, m.byte_order)][1]
                a0 = max(0, m.address)
                a1 = min(n_bytes, a0 + max(1, m.rows * m.cols * elem_sz))
                if a1 > a0:
                    merged_spans.append((a0, a1, m.name))

    # Default: if caller did not filter, include all difference ranges
    if not merged_spans:
        for r in find_difference_ranges(ori, mod, max_ranges=500):
            merged_spans.append((r["start"], r["end"], f"Diff 0x{r['start']:06X}"))

    if not merged_spans:
        raise ValueError("В активной версии нет отличий от ORI для создания скрипта.")

    # Deduplicate overlapping spans
    merged_spans.sort(key=lambda x: (x[0], x[1]))
    dedup: list[tuple[int, int, str]] = []
    for st, en, lbl in merged_spans:
        if dedup and st <= dedup[-1][1]:
            prev_st, prev_en, prev_lbl = dedup[-1]
            dedup[-1] = (prev_st, max(prev_en, en), prev_lbl)
        else:
            dedup.append((st, en, lbl))

    ctx_len = 8
    patch_areas: list[ScriptPatchArea] = []
    for st, en, lbl in dedup:
        ctx_b = ori[max(0, st - ctx_len) : st]
        ctx_a = ori[en : min(n_bytes, en + ctx_len)]
        patch_areas.append(
            ScriptPatchArea(
                start=st,
                length=en - st,
                ori_hex=ori[st:en].hex(),
                mod_hex=mod[st:en].hex(),
                context_before_hex=ctx_b.hex(),
                context_after_hex=ctx_a.hex(),
                label=lbl,
            )
        )

    return WinOlsScript(
        name=name.strip() or f"Script ({proj.name})",
        description=description.strip(),
        source_project=proj.name,
        ecu_brand=proj.ecu_info.ecu_brand,
        ecu_family=proj.ecu_info.ecu_family,
        sw_number=proj.ecu_info.sw_number,
        file_size=len(ori),
        transfer_mode=transfer_mode,
        allow_mode_override=allow_mode_override,
        transfer_map_structure=transfer_map_structure,
        require_sw_match=require_sw_match,
        require_size_match=require_size_match,
        max_offset_shift=max(0, int(max_offset_shift)),
        value_tolerance_pct=max(0.0, float(value_tolerance_pct)),
        areas=patch_areas,
        maps=chosen_maps if transfer_map_structure else [],
    )


def _bytes_match_with_tolerance(a: bytes, b: bytes, tol_pct: float) -> bool:
    if len(a) != len(b):
        return False
    if tol_pct <= 0.0:
        return a == b
    max_diff = max(1, int(round(255.0 * (tol_pct / 100.0))))
    return all(abs(x - y) <= max_diff for x, y in zip(a, b))


def _locate_area_in_buffer(
    buf: bytes,
    area: ScriptPatchArea,
    max_shift: int,
    tol_pct: float,
) -> Optional[int]:
    """Return matched start address in `buf`, or None if original bytes do not match."""
    ori_b = bytes.fromhex(area.ori_hex)
    n = len(ori_b)
    if n == 0:
        return None

    # 1. Exact address check first
    if 0 <= area.start and area.start + n <= len(buf):
        if _bytes_match_with_tolerance(buf[area.start : area.start + n], ori_b, tol_pct):
            return area.start

    # 2. Relocated pattern search within +/- max_shift bytes
    if max_shift > 0:
        ctx_b = bytes.fromhex(area.context_before_hex) if area.context_before_hex else b""
        ctx_a = bytes.fromhex(area.context_after_hex) if area.context_after_hex else b""
        needle = ctx_b + ori_b + ctx_a
        lo = max(0, area.start - max_shift - len(ctx_b))
        hi = min(len(buf), area.start + max_shift + n + len(ctx_a))
        pos = buf.find(needle, lo, hi)
        if pos != -1:
            return pos + len(ctx_b)
        if len(ori_b) >= 6:
            pos2 = buf.find(ori_b, max(0, area.start - max_shift), min(len(buf), area.start + max_shift + n))
            if pos2 != -1:
                return pos2
    return None


def check_script_applicability(
    script: WinOlsScript,
    ori_data: bytes,
    active_data: bytes,
    ecu_info: EcuIdentification,
) -> ScriptApplicability:
    total_bytes = sum(a.length for a in script.areas)
    base_kwargs = dict(
        script_id=script.id,
        name=script.name,
        description=script.description,
        created_at=script.created_at,
        ecu_family=script.ecu_family,
        sw_number=script.sw_number,
        file_size=script.file_size,
        areas_count=len(script.areas),
        total_bytes=total_bytes,
        transfer_mode=script.transfer_mode,
        allow_mode_override=script.allow_mode_override,
    )

    if not script.areas:
        return ScriptApplicability(**base_kwargs, applicable=False, matched_areas=0, reason="Скрипт пуст")

    if script.require_size_match and script.file_size > 0 and len(ori_data) != script.file_size:
        return ScriptApplicability(
            **base_kwargs,
            applicable=False,
            matched_areas=0,
            reason=f"Размер файла не совпадает ({len(ori_data)} != {script.file_size})",
        )

    if script.require_sw_match and script.sw_number and ecu_info.sw_number != script.sw_number:
        return ScriptApplicability(
            **base_kwargs,
            applicable=False,
            matched_areas=0,
            reason=f"SW не совпадает ({ecu_info.sw_number or '—'} != {script.sw_number})",
        )

    matched = 0
    already_mod = 0
    shifts: list[int] = []
    for area in script.areas:
        loc = _locate_area_in_buffer(ori_data, area, script.max_offset_shift, script.value_tolerance_pct)
        if loc is not None:
            matched += 1
            shifts.append(loc - area.start)
            mod_b = bytes.fromhex(area.mod_hex)
            if active_data[loc : loc + len(mod_b)] == mod_b:
                already_mod += 1

    ok = matched == len(script.areas)
    avg_shift = shifts[0] if shifts else 0
    reason = (
        "Уже применён к активной версии"
        if ok and already_mod == len(script.areas)
        else ("100% совпадение байт ORI" if ok else f"Совпало областей: {matched}/{len(script.areas)}")
    )
    return ScriptApplicability(
        **base_kwargs,
        applicable=ok,
        already_applied=ok and already_mod == len(script.areas),
        matched_areas=matched,
        detected_shift=avg_shift,
        reason=reason,
    )


def execute_script_on_project(
    store: ProjectStore,
    proj: LoadedProject,
    script: WinOlsScript,
    new_version_name: str = "",
    mode_override: Optional[Literal["absolute", "difference", "percent"]] = None,
) -> dict:
    """Verify & apply `script` onto `proj`, automatically preserving ORI by creating a new version if needed."""
    ori_bytes = bytes(proj.ori_buffer)
    status = check_script_applicability(script, ori_bytes, bytes(proj.active_buffer), proj.ecu_info)
    if not status.applicable:
        raise ValueError(f"Скрипт «{script.name}» не подходит к этой прошивке: {status.reason}")

    # Preserve ORI: if active is ORI or user gave a new version name, create a new version first!
    created_ver_id = proj.active_version_id
    if new_version_name.strip() or proj.active_version_id == "ori":
        ver_name = new_version_name.strip() or script.name
        ver = store.create_version(
            proj.id,
            name=ver_name,
            description=f"Применён скрипт WinOLS: {script.name}",
            source_version_id=proj.active_version_id,
        )
        proj.active_version_id = ver.id
        created_ver_id = ver.id

    proj.push_undo_snapshot()
    target_buf = proj.active_buffer
    eff_mode = (
        mode_override
        if (mode_override and script.allow_mode_override)
        else script.transfer_mode
    )

    patched_bytes = 0
    for area in script.areas:
        loc = _locate_area_in_buffer(ori_bytes, area, script.max_offset_shift, script.value_tolerance_pct)
        if loc is None:
            continue
        ori_b = bytes.fromhex(area.ori_hex)
        mod_b = bytes.fromhex(area.mod_hex)
        for i in range(len(mod_b)):
            dst = loc + i
            if dst >= len(target_buf):
                break
            if eff_mode == "absolute":
                target_buf[dst] = mod_b[i]
            elif eff_mode == "difference":
                delta = mod_b[i] - ori_b[i]
                target_buf[dst] = max(0, min(255, target_buf[dst] + delta))
            elif eff_mode == "percent":
                ratio = (mod_b[i] / ori_b[i]) if ori_b[i] > 0 else 1.0
                target_buf[dst] = max(0, min(255, int(round(target_buf[dst] * ratio))))
            patched_bytes += 1

    transferred_maps = 0
    if script.transfer_map_structure and script.maps:
        existing_addrs = {m.address for m in proj.maps}
        shift = status.detected_shift
        for sm in script.maps:
            cloned = sm.model_copy(deep=True)
            cloned.id = f"scr_{uuid.uuid4().hex[:8]}"
            cloned.address = max(0, cloned.address + shift)
            if cloned.x_axis.address is not None:
                cloned.x_axis.address = max(0, cloned.x_axis.address + shift)
            if cloned.y_axis.address is not None:
                cloned.y_axis.address = max(0, cloned.y_axis.address + shift)
            if cloned.address not in existing_addrs:
                proj.maps.append(cloned)
                existing_addrs.add(cloned.address)
                transferred_maps += 1
        proj.maps.sort(key=lambda m: m.address)

    proj.flush_version_binary(created_ver_id)
    proj.save_metadata()
    ver_obj = next((v for v in proj.versions if v.id == created_ver_id), None)
    return {
        "script_id": script.id,
        "script_name": script.name,
        "version_id": created_ver_id,
        "version_name": ver_obj.name if ver_obj else created_ver_id,
        "patched_areas": len(script.areas),
        "patched_bytes": patched_bytes,
        "detected_shift": status.detected_shift,
        "transferred_maps": transferred_maps,
    }
