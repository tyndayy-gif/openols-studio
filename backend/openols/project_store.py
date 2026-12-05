"""Persistent WinOLS-style project & multi-version workspace store."""

from __future__ import annotations

import hashlib
import json
import shutil
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

import numpy as np

from .binary_io import identify_ecu, parse_firmware_bytes
from .models import (
    CustomChecksumRange,
    EcuIdentification,
    FirmwareVersionInfo,
    MapDefinition,
    ProjectSummary,
)


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()[:16]


def _count_diff_bytes(a: bytes, b: bytes) -> int:
    n = min(len(a), len(b))
    if n == 0:
        return abs(len(a) - len(b))
    arr_a = np.frombuffer(a[:n], dtype=np.uint8)
    arr_b = np.frombuffer(b[:n], dtype=np.uint8)
    return int(np.sum(arr_a != arr_b)) + abs(len(a) - len(b))


class LoadedProject:
    """In-memory cache + disk-backed state for a multi-version ECU project."""

    def __init__(
        self,
        project_dir: Path,
        project_id: str,
        name: str,
        original_filename: str,
        base_address: int,
        created_at: str,
        updated_at: str,
        ecu_info: EcuIdentification,
        versions: list[FirmwareVersionInfo],
        active_version_id: str,
        maps: list[MapDefinition],
        custom_checksums: list[CustomChecksumRange],
        buffers: dict[str, bytearray],
    ) -> None:
        self.project_dir = project_dir
        self.id = project_id
        self.name = name
        self.original_filename = original_filename
        self.base_address = base_address
        self.created_at = created_at
        self.updated_at = updated_at
        self.ecu_info = ecu_info
        self.versions = versions
        self.active_version_id = active_version_id
        self.maps = maps
        self.custom_checksums = custom_checksums
        self.buffers = buffers  # version_id -> bytearray
        self.undo_stacks: dict[str, list[bytes]] = {}
        self.redo_stacks: dict[str, list[bytes]] = {}

    def push_undo_snapshot(self, version_id: Optional[str] = None, max_depth: int = 25) -> None:
        vid = version_id or self.active_version_id
        if vid == "ori" or vid not in self.buffers:
            return
        stack = self.undo_stacks.setdefault(vid, [])
        snap = bytes(self.buffers[vid])
        if stack and stack[-1] == snap:
            return
        stack.append(snap)
        if len(stack) > max_depth:
            stack.pop(0)
        self.redo_stacks[vid] = []

    def undo(self) -> bool:
        vid = self.active_version_id
        stack = self.undo_stacks.get(vid, [])
        if not stack:
            return False
        self.redo_stacks.setdefault(vid, []).append(bytes(self.buffers[vid]))
        prev = stack.pop()
        self.buffers[vid][:] = prev
        self.flush_version_binary(vid)
        return True

    def redo(self) -> bool:
        vid = self.active_version_id
        stack = self.redo_stacks.get(vid, [])
        if not stack:
            return False
        self.undo_stacks.setdefault(vid, []).append(bytes(self.buffers[vid]))
        nxt = stack.pop()
        self.buffers[vid][:] = nxt
        self.flush_version_binary(vid)
        return True

    @property
    def ori_buffer(self) -> bytes:
        return bytes(self.buffers["ori"])

    @property
    def active_buffer(self) -> bytearray:
        return self.buffers[self.active_version_id]

    def summary(self) -> ProjectSummary:
        return ProjectSummary(
            id=self.id,
            name=self.name,
            created_at=self.created_at,
            updated_at=self.updated_at,
            original_filename=self.original_filename,
            ecu_info=self.ecu_info,
            versions=self.versions,
            active_version_id=self.active_version_id,
            maps_count=len(self.maps),
            custom_checksums=self.custom_checksums,
            can_undo=bool(self.undo_stacks.get(self.active_version_id)),
            can_redo=bool(self.redo_stacks.get(self.active_version_id)),
        )

    def save_metadata(self) -> None:
        self.updated_at = _utc_now()
        ori = self.ori_buffer
        for v in self.versions:
            v_buf = bytes(self.buffers[v.id])
            v.sha256 = _sha256(v_buf)
            v.modified_bytes_count = 0 if v.id == "ori" else _count_diff_bytes(ori, v_buf)

        meta = {
            "id": self.id,
            "name": self.name,
            "original_filename": self.original_filename,
            "base_address": self.base_address,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "ecu_info": self.ecu_info.model_dump(),
            "versions": [v.model_dump() for v in self.versions],
            "active_version_id": self.active_version_id,
            "maps": [m.model_dump() for m in self.maps],
            "custom_checksums": [c.model_dump() for c in self.custom_checksums],
        }
        (self.project_dir / "project.json").write_text(
            json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8"
        )

    def flush_version_binary(self, version_id: Optional[str] = None) -> None:
        vid = version_id or self.active_version_id
        versions_dir = self.project_dir / "versions"
        versions_dir.mkdir(parents=True, exist_ok=True)
        (versions_dir / f"{vid}.bin").write_bytes(bytes(self.buffers[vid]))
        self.save_metadata()


class ProjectStore:
    """Manages all ECU remapping projects stored on disk."""

    def __init__(self, workspace_root: Path) -> None:
        self.workspace_root = workspace_root
        self.workspace_root.mkdir(parents=True, exist_ok=True)
        self._cache: dict[str, LoadedProject] = {}

    def list_projects(self) -> list[ProjectSummary]:
        summaries: list[ProjectSummary] = []
        for child in sorted(self.workspace_root.iterdir()):
            if child.is_dir() and (child / "project.json").exists():
                proj = self.get_project(child.name)
                if proj is not None:
                    summaries.append(proj.summary())
        summaries.sort(key=lambda s: s.updated_at, reverse=True)
        return summaries

    def create_project(
        self,
        name: str,
        raw_file_bytes: bytes,
        filename: str,
    ) -> LoadedProject:
        fw_bytes, base_addr = parse_firmware_bytes(raw_file_bytes, filename)
        if not fw_bytes:
            raise ValueError("Файл прошивки пуст или не удалось распознать данные.")

        project_id = uuid.uuid4().hex[:10]
        pdir = self.workspace_root / project_id
        (pdir / "versions").mkdir(parents=True, exist_ok=True)

        ecu_info = identify_ecu(fw_bytes)
        now = _utc_now()

        ori_ver = FirmwareVersionInfo(
            id="ori",
            name="ORI (Original Stock)",
            description="Неизменяемый эталонный стоковый дамп",
            created_at=now,
            parent_id=None,
            modified_bytes_count=0,
            sha256=_sha256(fw_bytes),
        )
        mod_id = "mod_stage1"
        mod_ver = FirmwareVersionInfo(
            id=mod_id,
            name="Stage 1 (Working Mod)",
            description="Рабочая версия для калибровки",
            created_at=now,
            parent_id="ori",
            modified_bytes_count=0,
            sha256=_sha256(fw_bytes),
        )

        (pdir / "versions" / "ori.bin").write_bytes(fw_bytes)
        (pdir / "versions" / f"{mod_id}.bin").write_bytes(fw_bytes)

        project = LoadedProject(
            project_dir=pdir,
            project_id=project_id,
            name=name.strip() or filename,
            original_filename=filename,
            base_address=base_addr,
            created_at=now,
            updated_at=now,
            ecu_info=ecu_info,
            versions=[ori_ver, mod_ver],
            active_version_id=mod_id,
            maps=[],
            custom_checksums=[],
            buffers={
                "ori": bytearray(fw_bytes),
                mod_id: bytearray(fw_bytes),
            },
        )
        project.save_metadata()
        self._cache[project_id] = project
        return project

    def get_project(self, project_id: str) -> Optional[LoadedProject]:
        if project_id in self._cache:
            return self._cache[project_id]

        pdir = self.workspace_root / project_id
        meta_path = pdir / "project.json"
        if not meta_path.exists():
            return None

        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        versions = [FirmwareVersionInfo(**v) for v in meta.get("versions", [])]
        buffers: dict[str, bytearray] = {}
        for v in versions:
            vpath = pdir / "versions" / f"{v.id}.bin"
            buffers[v.id] = bytearray(vpath.read_bytes()) if vpath.exists() else bytearray()

        proj = LoadedProject(
            project_dir=pdir,
            project_id=meta["id"],
            name=meta["name"],
            original_filename=meta.get("original_filename", "firmware.bin"),
            base_address=meta.get("base_address", 0),
            created_at=meta["created_at"],
            updated_at=meta["updated_at"],
            ecu_info=EcuIdentification(**meta["ecu_info"]),
            versions=versions,
            active_version_id=meta["active_version_id"],
            maps=[MapDefinition(**m) for m in meta.get("maps", [])],
            custom_checksums=[CustomChecksumRange(**c) for c in meta.get("custom_checksums", [])],
            buffers=buffers,
        )
        self._cache[project_id] = proj
        return proj

    def create_version(
        self,
        project_id: str,
        name: str,
        description: str = "",
        source_version_id: Optional[str] = None,
        imported_bytes: Optional[bytes] = None,
        imported_filename: str = "",
    ) -> FirmwareVersionInfo:
        proj = self.get_project(project_id)
        if proj is None:
            raise KeyError(f"Проект {project_id} не найден")

        vid = f"ver_{uuid.uuid4().hex[:8]}"
        if imported_bytes is not None:
            parsed, _ = parse_firmware_bytes(imported_bytes, imported_filename)
            # Align buffer length if slightly different or keep parsed
            raw = bytearray(parsed)
            parent = "ori"
        else:
            parent = source_version_id or proj.active_version_id
            raw = bytearray(proj.buffers[parent])

        ver = FirmwareVersionInfo(
            id=vid,
            name=name.strip() or f"Mod {len(proj.versions)}",
            description=description,
            created_at=_utc_now(),
            parent_id=parent,
            modified_bytes_count=_count_diff_bytes(proj.ori_buffer, bytes(raw)),
            sha256=_sha256(bytes(raw)),
        )
        proj.versions.append(ver)
        proj.buffers[vid] = raw
        proj.active_version_id = vid
        proj.flush_version_binary(vid)
        return ver

    def delete_project(self, project_id: str) -> bool:
        self._cache.pop(project_id, None)
        pdir = self.workspace_root / project_id
        if pdir.exists():
            shutil.rmtree(pdir)
            return True
        return False
