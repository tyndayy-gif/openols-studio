"""Universal ECU firmware binary I/O: .bin, Intel .hex, Motorola .s19, ECU auto-ID, and matrix operations."""

from __future__ import annotations

import math
import re
import struct
from typing import Iterable

import numpy as np

from .models import (
    AxisDefinition,
    AxisSource,
    ByteOrder,
    DataType,
    DetailedDiffZone,
    EcuIdentification,
    MapDataPayload,
    MapDefinition,
    MathOperationRequest,
    MatrixLayout,
    SearchHit,
)

DTYPE_SPECS: dict[tuple[DataType, ByteOrder], tuple[str, int, float, float, bool]] = {
    (DataType.U8, ByteOrder.LOHI): ("<u1", 1, 0.0, 255.0, True),
    (DataType.U8, ByteOrder.HILO): (">u1", 1, 0.0, 255.0, True),
    (DataType.I8, ByteOrder.LOHI): ("<i1", 1, -128.0, 127.0, True),
    (DataType.I8, ByteOrder.HILO): (">i1", 1, -128.0, 127.0, True),
    (DataType.U16, ByteOrder.LOHI): ("<u2", 2, 0.0, 65535.0, True),
    (DataType.U16, ByteOrder.HILO): (">u2", 2, 0.0, 65535.0, True),
    (DataType.I16, ByteOrder.LOHI): ("<i2", 2, -32768.0, 32767.0, True),
    (DataType.I16, ByteOrder.HILO): (">i2", 2, -32768.0, 32767.0, True),
    (DataType.U32, ByteOrder.LOHI): ("<u4", 4, 0.0, 4294967295.0, True),
    (DataType.U32, ByteOrder.HILO): (">u4", 4, 0.0, 4294967295.0, True),
    (DataType.I32, ByteOrder.LOHI): ("<i4", 4, -2147483648.0, 2147483647.0, True),
    (DataType.I32, ByteOrder.HILO): (">i4", 4, -2147483648.0, 2147483647.0, True),
    (DataType.F32, ByteOrder.LOHI): ("<f4", 4, -3.4e38, 3.4e38, False),
    (DataType.F32, ByteOrder.HILO): (">f4", 4, -3.4e38, 3.4e38, False),
}


def parse_firmware_bytes(raw_file: bytes, filename: str = "") -> tuple[bytes, int]:
    """
    Parse .bin, Intel .hex, or Motorola .s19/.srec/.mot into contiguous raw flash bytes.
    Returns (firmware_bytes, base_address).
    """
    ext = filename.lower().rsplit(".", 1)[-1] if "." in filename else ""
    stripped = raw_file.lstrip()

    # Check Intel HEX signature
    if ext in {"hex", "ihx", "eep"} or (stripped.startswith(b":") and _looks_like_intel_hex(stripped)):
        return parse_intel_hex(raw_file.decode("ascii", errors="ignore"))

    # Check Motorola S-Record signature
    if ext in {"s19", "s28", "s37", "srec", "mot"} or (
        stripped[:2] in {b"S0", b"S1", b"S2", b"S3"} and _looks_like_srec(stripped)
    ):
        return parse_motorola_srec(raw_file.decode("ascii", errors="ignore"))

    return raw_file, 0


def _looks_like_intel_hex(data: bytes) -> bool:
    first_line = data.splitlines()[0].strip() if data else b""
    if len(first_line) < 11 or not first_line.startswith(b":"):
        return False
    return all(c in b"0123456789ABCDEFabcdef" for c in first_line[1:])


def _looks_like_srec(data: bytes) -> bool:
    first_line = data.splitlines()[0].strip() if data else b""
    if len(first_line) < 10 or first_line[0:1] != b"S":
        return False
    return all(c in b"0123456789ABCDEFabcdef" for c in first_line[2:])


def parse_intel_hex(text: str) -> tuple[bytes, int]:
    """Parse Intel HEX (I8HEX, I16HEX, I32HEX) into contiguous binary buffer padded with 0xFF."""
    upper_addr = 0
    seg_addr = 0
    chunks: list[tuple[int, bytes]] = []
    min_addr: int | None = None
    max_addr = 0

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or not line.startswith(":"):
            continue
        byte_count = int(line[1:3], 16)
        addr16 = int(line[3:7], 16)
        rec_type = int(line[7:9], 16)
        payload = bytes.fromhex(line[9 : 9 + byte_count * 2])

        if rec_type == 0x00:  # Data record
            abs_addr = upper_addr + seg_addr + addr16
            chunks.append((abs_addr, payload))
            if min_addr is None or abs_addr < min_addr:
                min_addr = abs_addr
            end_addr = abs_addr + len(payload)
            if end_addr > max_addr:
                max_addr = end_addr
        elif rec_type == 0x01:  # EOF
            break
        elif rec_type == 0x02 and len(payload) >= 2:  # Extended Segment Address
            seg_addr = int.from_bytes(payload[:2], "big") << 4
            upper_addr = 0
        elif rec_type == 0x04 and len(payload) >= 2:  # Extended Linear Address
            upper_addr = int.from_bytes(payload[:2], "big") << 16
            seg_addr = 0

    if min_addr is None or max_addr <= min_addr:
        return b"", 0

    base = min_addr
    buf = bytearray(b"\xff" * (max_addr - base))
    for addr, payload in chunks:
        offset = addr - base
        buf[offset : offset + len(payload)] = payload
    return bytes(buf), base


def export_intel_hex(data: bytes, base_address: int = 0, bytes_per_line: int = 32) -> bytes:
    """Serialize binary firmware buffer to Intel I32HEX format with valid record checksums."""
    lines: list[str] = []
    current_upper: int | None = None
    total = len(data)

    for offset in range(0, total, bytes_per_line):
        abs_addr = base_address + offset
        upper = (abs_addr >> 16) & 0xFFFF
        low16 = abs_addr & 0xFFFF
        chunk = data[offset : offset + bytes_per_line]

        # Handle crossing 64KB boundary within a single chunk
        if low16 + len(chunk) > 0x10000:
            split_len = 0x10000 - low16
            sub_chunks = [(abs_addr, chunk[:split_len]), (abs_addr + split_len, chunk[split_len:])]
        else:
            sub_chunks = [(abs_addr, chunk)]

        for sub_addr, sub_data in sub_chunks:
            sub_upper = (sub_addr >> 16) & 0xFFFF
            sub_low = sub_addr & 0xFFFF
            if sub_upper != current_upper:
                current_upper = sub_upper
                ext_bytes = [0x02, 0x00, 0x00, 0x04, (sub_upper >> 8) & 0xFF, sub_upper & 0xFF]
                csum = (-sum(ext_bytes)) & 0xFF
                lines.append(f":02000004{sub_upper:04X}{csum:02X}")

            rec_header = [len(sub_data), (sub_low >> 8) & 0xFF, sub_low & 0xFF, 0x00]
            csum = (-(sum(rec_header) + sum(sub_data))) & 0xFF
            lines.append(f":{len(sub_data):02X}{sub_low:04X}00{sub_data.hex().upper()}{csum:02X}")

    lines.append(":00000001FF")
    return ("\r\n".join(lines) + "\r\n").encode("ascii")


def parse_motorola_srec(text: str) -> tuple[bytes, int]:
    """Parse Motorola S-Record (S1/S2/S3) into contiguous binary buffer padded with 0xFF."""
    chunks: list[tuple[int, bytes]] = []
    min_addr: int | None = None
    max_addr = 0

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if len(line) < 4 or line[0] != "S":
            continue
        rtype = line[1]
        count = int(line[2:4], 16)
        raw_bytes = bytes.fromhex(line[4 : 4 + count * 2])
        if rtype == "1" and len(raw_bytes) >= 3:
            addr = int.from_bytes(raw_bytes[:2], "big")
            payload = raw_bytes[2:-1]
        elif rtype == "2" and len(raw_bytes) >= 4:
            addr = int.from_bytes(raw_bytes[:3], "big")
            payload = raw_bytes[3:-1]
        elif rtype == "3" and len(raw_bytes) >= 5:
            addr = int.from_bytes(raw_bytes[:4], "big")
            payload = raw_bytes[4:-1]
        else:
            continue

        chunks.append((addr, payload))
        if min_addr is None or addr < min_addr:
            min_addr = addr
        if addr + len(payload) > max_addr:
            max_addr = addr + len(payload)

    if min_addr is None or max_addr <= min_addr:
        return b"", 0

    base = min_addr
    buf = bytearray(b"\xff" * (max_addr - base))
    for addr, payload in chunks:
        offset = addr - base
        buf[offset : offset + len(payload)] = payload
    return bytes(buf), base


def export_motorola_srec(data: bytes, base_address: int = 0, bytes_per_line: int = 32) -> bytes:
    """Export binary buffer to Motorola S3 (32-bit address) S-Record format."""
    lines: list[str] = []
    header_payload = b"OPENOLS"
    s0_body = bytes([len(header_payload) + 3, 0x00, 0x00]) + header_payload
    s0_csum = (~sum(s0_body)) & 0xFF
    lines.append(f"S0{s0_body.hex().upper()}{s0_csum:02X}")

    for offset in range(0, len(data), bytes_per_line):
        addr = base_address + offset
        chunk = data[offset : offset + bytes_per_line]
        addr_bytes = addr.to_bytes(4, "big")
        count = len(chunk) + 5  # 4 addr bytes + payload + 1 checksum byte
        body = bytes([count]) + addr_bytes + chunk
        csum = (~sum(body)) & 0xFF
        lines.append(f"S3{body.hex().upper()}{csum:02X}")

    term_addr = base_address.to_bytes(4, "big")
    s7_body = bytes([5]) + term_addr
    s7_csum = (~sum(s7_body)) & 0xFF
    lines.append(f"S7{s7_body.hex().upper()}{s7_csum:02X}")
    return ("\r\n".join(lines) + "\r\n").encode("ascii")


def identify_ecu(data: bytes) -> EcuIdentification:
    """
    Universal ECU identification scanner across all major automotive ECU families:
    Bosch (EDC15/16/17, ME7/MED9/MED17/MD1/MG1), Siemens/Continental (SIM2K, SID, PCR, EMS),
    Delphi, Denso, Magneti Marelli, Valeo, Kefico, Janvar/M74/M86, and generic dumps.
    """
    ascii_matches = re.findall(rb"[ -~]{5,64}", data)
    strings: list[str] = []
    seen: set[str] = set()
    for raw_s in ascii_matches:
        s = raw_s.decode("ascii", errors="ignore").strip()
        if len(s) >= 5 and any(ch.isalnum() for ch in s):
            if s not in seen:
                seen.add(s)
                strings.append(s)

    joined = "\n".join(strings)
    brand = "Universal / Generic"
    family = "Raw Calibration / Full Flash"
    hw_num = ""
    sw_num = ""
    part_num = ""
    mcu_hint = "Auto-detected by endianness analysis"

    # Bosch HW (0281xxxxxx Diesel / 0261xxxxxx Petrol) & SW (1037xxxxxx / 10SWxxxxxx)
    m_hw_diesel = re.search(r"\b(0\s*281\s*\d{3}\s*\d{3}|0281\d{6})\b", joined)
    m_hw_petrol = re.search(r"\b(0\s*261\s*[\dA-Z]\d{2}\s*\d{3}|0261[\dA-Z]\d{5})\b", joined)
    m_sw_bosch = re.search(r"\b(1037\d{6}|10SW\d{6})\b", joined)

    if m_hw_diesel or "EDC15" in joined or "EDC16" in joined or "EDC17" in joined or "MD1" in joined:
        brand = "Bosch"
        if m_hw_diesel:
            hw_num = re.sub(r"\s+", "", m_hw_diesel.group(1))
        if "EDC15" in joined:
            family = "Bosch EDC15 (Common Rail / TDI)"
            mcu_hint = "Infineon C167 (16-bit Little-Endian)"
        elif "EDC16" in joined:
            family = "Bosch EDC16"
            mcu_hint = "Motorola/Freescale MPC5xx (Big-Endian)"
        elif "EDC17" in joined:
            family = "Bosch EDC17"
            mcu_hint = "Infineon TriCore TC17xx (Little-Endian)"
        elif "MD1" in joined:
            family = "Bosch MD1"
            mcu_hint = "Infineon Aurix TC2xx/TC3xx (Little-Endian)"
        else:
            family = "Bosch Diesel ECU"
    elif m_hw_petrol or any(tag in joined for tag in ("ME7", "MED9", "MED17", "MG1", "ME17")):
        brand = "Bosch"
        if m_hw_petrol:
            hw_num = re.sub(r"\s+", "", m_hw_petrol.group(1))
        for tag, desc, mcu in [
            ("ME7", "Bosch ME7.x", "Infineon C167 (16-bit Little-Endian)"),
            ("MED9", "Bosch MED9.x", "PowerPC MPC5xx (Big-Endian)"),
            ("MED17", "Bosch MED17.x", "Infineon TriCore TC17xx (Little-Endian)"),
            ("ME17", "Bosch ME17.x", "Infineon TriCore TC17xx (Little-Endian)"),
            ("MG1", "Bosch MG1", "Infineon Aurix TC2xx/TC3xx (Little-Endian)"),
        ]:
            if tag in joined:
                family = desc
                mcu_hint = mcu
                break
        else:
            family = "Bosch Motronic ECU"

    if m_sw_bosch:
        sw_num = m_sw_bosch.group(1)

    # Siemens / Continental
    if brand == "Universal / Generic":
        m_siemens = re.search(r"\b(5WS4\w+|5WP4\w+|SIM2K[\w-]*|SID\d+\w*|PCR2\.1|EMS31\w+)\b", joined)
        if m_siemens:
            brand = "Siemens / Continental"
            family = m_siemens.group(1)

    # Denso
    if brand == "Universal / Generic":
        m_denso = re.search(r"\b(8966[13]-\w+|275\d{3}-\d{4}|SH705[589])\b", joined)
        if m_denso:
            brand = "Denso"
            family = f"Denso ({m_denso.group(1)})"
            mcu_hint = "Renesas SuperH SH705x / NEC 76F00xx"

    # Delphi / Marelli / Valeo (enhanced DCM3.x / DCM6.2 / DCM7.1 / CRD detection)
    if brand == "Universal / Generic":
        m_delphi = re.search(r"\b(DCM\s*[367]\.\d\w*|CRD[23]\w*|MT80|MT22\.\d)\b", joined)
        if m_delphi:
            brand = "Delphi"
            clean_delphi = re.sub(r"\s+", "", m_delphi.group(1))
            family = f"Delphi {clean_delphi}"
            if "DCM6" in family or "DCM7" in family or "CRD3" in family:
                mcu_hint = "Infineon TriCore / NXP MPC5674"
            else:
                mcu_hint = "Renesas SH7059 / Motorola MPC55xx"
        else:
            for tag, bname, fam in [
                ("DCM", "Delphi", "Delphi DCM Diesel"),
                ("MJD", "Magneti Marelli", "Marelli Multijet"),
                ("IAW", "Magneti Marelli", "Marelli IAW"),
                ("V40", "Valeo", "Valeo V40/V42"),
            ]:
                if tag in joined:
                    brand = bname
                    family = fam
                    break

    # OEM Part Numbers (VAG, BMW, Mercedes, PSA, Отечественные)
    m_vag = re.search(r"\b([0-9][0-9A-Z][A-Z]\s*90[679]\s*\d{3}\s*[A-Z]{0,2})\b", joined)
    if m_vag:
        part_num = re.sub(r"\s+", "", m_vag.group(1))
    else:
        m_psa = re.search(r"\b(96\d{8})\b", joined)
        if m_psa:
            part_num = m_psa.group(1)

    # Statistical endianness detector: count monotonic ascending 8-element uint16 runs in LoHi vs HiLo
    suggested_order = _detect_dominant_endianness(data, family)
    interesting_strings = [
        s for s in strings if any(k in s.upper() for k in ("BOSCH", "EDC", "MED", "ME7", "1037", "0281", "0261", "SIEMENS", "DENSO", "DELPHI", "906", "SW", "HW", "VER"))
    ]
    if len(interesting_strings) < 25:
        for s in strings:
            if s not in interesting_strings:
                interesting_strings.append(s)
            if len(interesting_strings) >= 25:
                break

    return EcuIdentification(
        ecu_brand=brand,
        ecu_family=family,
        hw_number=hw_num,
        sw_number=sw_num,
        part_number=part_num,
        detected_mcu_hint=mcu_hint,
        suggested_byte_order=suggested_order,
        suggested_data_type=DataType.U16,
        file_size=len(data),
        ascii_strings=interesting_strings[:30],
    )


def _detect_dominant_endianness(data: bytes, family_hint: str) -> ByteOrder:
    if any(k in family_hint for k in ("EDC16", "MED9", "MPC5", "SH705")):
        return ByteOrder.HILO
    if any(k in family_hint for k in ("EDC15", "EDC17", "ME7", "MED17", "MD1", "MG1")):
        return ByteOrder.LOHI
    if len(data) < 256:
        return ByteOrder.LOHI

    even_len = (len(data) // 2) * 2
    sample = data[: min(even_len, 524288)]
    arr_le = np.frombuffer(sample, dtype="<u2")
    arr_be = np.frombuffer(sample, dtype=">u2")

    score_le = _count_axis_like_runs(arr_le)
    score_be = _count_axis_like_runs(arr_be)
    return ByteOrder.HILO if score_be > score_le * 1.25 else ByteOrder.LOHI


def _count_axis_like_runs(arr: np.ndarray) -> int:
    if len(arr) < 16:
        return 0
    diffs = np.diff(arr.astype(np.int32))
    valid_step = (diffs > 5) & (diffs < 2500) & (arr[:-1] > 0) & (arr[:-1] < 60000)
    # Count sliding windows of 6 consecutive valid ascending steps
    kernel = np.ones(6, dtype=np.int32)
    conv = np.convolve(valid_step.astype(np.int32), kernel, mode="valid")
    return int(np.sum(conv == 6))


def read_values_1d(
    data: bytes,
    address: int,
    count: int,
    data_type: DataType,
    byte_order: ByteOrder,
) -> np.ndarray:
    """Read `count` typed elements starting at `address` as float64 numpy array."""
    np_dtype, elem_size, _, _, _ = DTYPE_SPECS[(data_type, byte_order)]
    total_bytes = count * elem_size
    if count <= 0 or address < 0 or address + total_bytes > len(data):
        # Gracefully pad out-of-range reads with zeros
        chunk = bytearray(total_bytes)
        if 0 <= address < len(data):
            avail = data[address : min(len(data), address + total_bytes)]
            chunk[: len(avail)] = avail
        return np.frombuffer(bytes(chunk), dtype=np_dtype).astype(np.float64)
    return np.frombuffer(data, dtype=np_dtype, count=count, offset=address).astype(np.float64)


def resolve_axis_values(data: bytes, axis: AxisDefinition, expected_len: int) -> list[float]:
    length = max(1, expected_len)
    if axis.source == AxisSource.FIXED and axis.fixed_values:
        vals = list(axis.fixed_values[:length])
        while len(vals) < length:
            vals.append(float(len(vals)))
        out = [round(v, axis.formula.precision) for v in vals]
    elif axis.source == AxisSource.ADDRESS and axis.address is not None:
        raw = read_values_1d(data, axis.address, length, axis.data_type, axis.byte_order)
        out = [round(axis.formula.raw_to_phys(float(v)), axis.formula.precision) for v in raw]
    else:
        out = [float(i) for i in range(length)]

    if axis.reversed:
        out.reverse()
    return out


def read_map_matrices(
    data: bytes,
    map_def: MapDefinition,
) -> tuple[np.ndarray, np.ndarray]:
    """Return (raw_matrix, phys_matrix) of shape (rows, cols), honoring skip_bytes & skip_bytes_per_line."""
    rows = max(1, map_def.rows)
    cols = max(1, map_def.cols)
    skip_cell = max(0, int(map_def.skip_bytes or 0))
    skip_line = max(0, int(map_def.skip_bytes_per_line or 0))

    if skip_cell == 0 and skip_line == 0:
        count = rows * cols
        raw_1d = read_values_1d(data, map_def.address, count, map_def.data_type, map_def.byte_order)
        if map_def.layout == MatrixLayout.COL_MAJOR:
            raw_mat = raw_1d.reshape((cols, rows)).T.copy()
        else:
            raw_mat = raw_1d.reshape((rows, cols)).copy()
    else:
        np_dtype, elem_size, _, _, _ = DTYPE_SPECS[(map_def.data_type, map_def.byte_order)]
        cell_stride = elem_size + skip_cell
        raw_mat = np.zeros((rows, cols), dtype=np.float64)
        n_bytes = len(data)
        if map_def.layout == MatrixLayout.COL_MAJOR:
            col_stride = rows * cell_stride + skip_line
            for c in range(cols):
                base_c = map_def.address + c * col_stride
                for r in range(rows):
                    off = base_c + r * cell_stride
                    if 0 <= off and off + elem_size <= n_bytes:
                        raw_mat[r, c] = float(np.frombuffer(data, dtype=np_dtype, count=1, offset=off)[0])
        else:
            row_stride = cols * cell_stride + skip_line
            for r in range(rows):
                base_r = map_def.address + r * row_stride
                for c in range(cols):
                    off = base_r + c * cell_stride
                    if 0 <= off and off + elem_size <= n_bytes:
                        raw_mat[r, c] = float(np.frombuffer(data, dtype=np_dtype, count=1, offset=off)[0])

    phys_mat = np.vectorize(map_def.formula.raw_to_phys, otypes=[np.float64])(raw_mat)
    return raw_mat, phys_mat


def build_map_payload(mod_data: bytes, ori_data: bytes, map_def: MapDefinition) -> MapDataPayload:
    rows = max(1, map_def.rows)
    cols = max(1, map_def.cols)
    x_vals = resolve_axis_values(mod_data, map_def.x_axis, cols)
    y_vals = resolve_axis_values(mod_data, map_def.y_axis, rows)

    raw_mod, phys_mod = read_map_matrices(mod_data, map_def)
    raw_ori, phys_ori = read_map_matrices(ori_data, map_def)

    prec = map_def.formula.precision
    delta = phys_mod - phys_ori
    with np.errstate(divide="ignore", invalid="ignore"):
        pct = np.where(np.abs(phys_ori) > 1e-9, (delta / np.abs(phys_ori)) * 100.0, 0.0)

    modified_cells = int(np.sum(np.abs(raw_mod - raw_ori) > 1e-6))

    return MapDataPayload(
        map_def=map_def,
        x_values=x_vals,
        y_values=y_vals,
        raw_matrix=np.round(raw_mod, 4).tolist(),
        phys_matrix=np.round(phys_mod, prec).tolist(),
        ori_raw_matrix=np.round(raw_ori, 4).tolist(),
        ori_phys_matrix=np.round(phys_ori, prec).tolist(),
        delta_matrix=np.round(delta, prec).tolist(),
        percent_matrix=np.round(pct, 2).tolist(),
        modified_cells=modified_cells,
    )


def write_raw_matrix_to_buffer(
    buf: bytearray,
    map_def: MapDefinition,
    raw_matrix: np.ndarray,
    target_addresses: Iterable[int] | None = None,
) -> None:
    """Write shape (rows, cols) raw_matrix into `buf` at `map_def.address` (and optional duplicate addresses)."""
    np_dtype, elem_size, min_val, max_val, is_int = DTYPE_SPECS[(map_def.data_type, map_def.byte_order)]
    clipped = np.clip(raw_matrix, min_val, max_val)
    if is_int:
        clipped = np.rint(clipped)

    skip_cell = max(0, int(map_def.skip_bytes or 0))
    skip_line = max(0, int(map_def.skip_bytes_per_line or 0))
    addresses = list(target_addresses) if target_addresses is not None else [map_def.address]

    if skip_cell == 0 and skip_line == 0:
        if map_def.layout == MatrixLayout.COL_MAJOR:
            flat = clipped.T.reshape(-1)
        else:
            flat = clipped.reshape(-1)

        encoded = flat.astype(np_dtype).tobytes()
        for addr in addresses:
            if 0 <= addr and addr + len(encoded) <= len(buf):
                buf[addr : addr + len(encoded)] = encoded
    else:
        rows, cols = clipped.shape
        cell_stride = elem_size + skip_cell
        n_bytes = len(buf)
        for addr in addresses:
            if map_def.layout == MatrixLayout.COL_MAJOR:
                col_stride = rows * cell_stride + skip_line
                for c in range(cols):
                    base_c = addr + c * col_stride
                    for r in range(rows):
                        off = base_c + r * cell_stride
                        if 0 <= off and off + elem_size <= n_bytes:
                            buf[off : off + elem_size] = np.array([clipped[r, c]], dtype=np_dtype).tobytes()
            else:
                row_stride = cols * cell_stride + skip_line
                for r in range(rows):
                    base_r = addr + r * row_stride
                    for c in range(cols):
                        off = base_r + c * cell_stride
                        if 0 <= off and off + elem_size <= n_bytes:
                            buf[off : off + elem_size] = np.array([clipped[r, c]], dtype=np_dtype).tobytes()


def apply_math_to_map(
    mod_buf: bytearray,
    ori_data: bytes,
    map_def: MapDefinition,
    req: MathOperationRequest,
) -> None:
    """Apply WinOLS-grade mathematical operation to selected cells (or entire map if cells is empty)."""
    raw_mod, phys_mod = read_map_matrices(bytes(mod_buf), map_def)
    raw_ori, phys_ori = read_map_matrices(ori_data, map_def)
    rows, cols = phys_mod.shape

    if req.cells:
        selected = [(r, c) for r, c in req.cells if 0 <= r < rows and 0 <= c < cols]
    else:
        selected = [(r, c) for r in range(rows) for c in range(cols)]

    if not selected:
        return

    new_phys = phys_mod.copy()
    op = req.operation

    if op == "add":
        for r, c in selected:
            new_phys[r, c] = phys_mod[r, c] + req.value
    elif op == "multiply":
        for r, c in selected:
            new_phys[r, c] = phys_mod[r, c] * req.value
    elif op == "percent":
        factor = 1.0 + (req.value / 100.0)
        for r, c in selected:
            new_phys[r, c] = phys_mod[r, c] * factor
    elif op == "set":
        for r, c in selected:
            new_phys[r, c] = req.value
    elif op == "restore_ori":
        new_raw = raw_mod.copy()
        for r, c in selected:
            new_raw[r, c] = raw_ori[r, c]
        targets = [map_def.address] + (map_def.duplicate_addresses if req.sync_duplicates else [])
        write_raw_matrix_to_buffer(mod_buf, map_def, new_raw, targets)
        return
    elif op == "smooth":
        # Neighbor-weighted smoothing (strength = clamp(req.value, 0.1..1.0) or default 0.5)
        alpha = min(1.0, max(0.1, req.value if req.value > 0 else 0.5))
        src = phys_mod.copy()
        for r, c in selected:
            r0, r1 = max(0, r - 1), min(rows - 1, r + 1)
            c0, c1 = max(0, c - 1), min(cols - 1, c + 1)
            neighborhood = src[r0 : r1 + 1, c0 : c1 + 1]
            avg = float(np.mean(neighborhood))
            new_phys[r, c] = src[r, c] * (1.0 - alpha) + avg * alpha
    elif op == "interpolate_row":
        rows_map: dict[int, list[int]] = {}
        for r, c in selected:
            rows_map.setdefault(r, []).append(c)
        for r, col_list in rows_map.items():
            c_min, c_max = min(col_list), max(col_list)
            if c_max > c_min:
                v0, v1 = phys_mod[r, c_min], phys_mod[r, c_max]
                for c in range(c_min, c_max + 1):
                    t = (c - c_min) / (c_max - c_min)
                    new_phys[r, c] = v0 + t * (v1 - v0)
    elif op == "interpolate_col":
        cols_map: dict[int, list[int]] = {}
        for r, c in selected:
            cols_map.setdefault(c, []).append(r)
        for c, row_list in cols_map.items():
            r_min, r_max = min(row_list), max(row_list)
            if r_max > r_min:
                v0, v1 = phys_mod[r_min, c], phys_mod[r_max, c]
                for r in range(r_min, r_max + 1):
                    t = (r - r_min) / (r_max - r_min)
                    new_phys[r, c] = v0 + t * (v1 - v0)
    elif op == "interpolate_2d":
        r_min = min(r for r, _ in selected)
        r_max = max(r for r, _ in selected)
        c_min = min(c for _, c in selected)
        c_max = max(c for _, c in selected)
        q00 = phys_mod[r_min, c_min]
        q01 = phys_mod[r_min, c_max]
        q10 = phys_mod[r_max, c_min]
        q11 = phys_mod[r_max, c_max]
        dr = max(1, r_max - r_min)
        dc = max(1, c_max - c_min)
        for r in range(r_min, r_max + 1):
            ty = (r - r_min) / dr if r_max > r_min else 0.0
            for c in range(c_min, c_max + 1):
                tx = (c - c_min) / dc if c_max > c_min else 0.0
                top = q00 * (1.0 - tx) + q01 * tx
                bot = q10 * (1.0 - tx) + q11 * tx
                new_phys[r, c] = top * (1.0 - ty) + bot * ty

    new_raw = raw_mod.copy()
    for r in range(rows):
        for c in range(cols):
            if abs(new_phys[r, c] - phys_mod[r, c]) > 1e-12:
                new_raw[r, c] = map_def.formula.phys_to_raw(float(new_phys[r, c]))

    targets = [map_def.address] + (map_def.duplicate_addresses if req.sync_duplicates else [])
    write_raw_matrix_to_buffer(mod_buf, map_def, new_raw, targets)


def find_difference_ranges(data_a: bytes, data_b: bytes, max_ranges: int = 500) -> list[dict[str, int]]:
    """Fast vectorized difference block finder between ORI and MOD firmware dumps."""
    min_len = min(len(data_a), len(data_b))
    if min_len == 0:
        return []
    arr_a = np.frombuffer(data_a[:min_len], dtype=np.uint8)
    arr_b = np.frombuffer(data_b[:min_len], dtype=np.uint8)
    diff_mask = arr_a != arr_b
    if not np.any(diff_mask):
        return []

    padded = np.concatenate(([False], diff_mask, [False]))
    changes = np.flatnonzero(padded[1:] != padded[:-1])
    starts = changes[0::2]
    ends = changes[1::2]

    # Merge tiny gaps (<= 4 unchanged bytes inside a 16/32-bit modified map)
    merged: list[tuple[int, int]] = []
    for s, e in zip(starts.tolist(), ends.tolist()):
        if merged and s - merged[-1][1] <= 4:
            merged[-1] = (merged[-1][0], e)
        else:
            merged.append((s, e))

    return [
        {"start": s, "end": e, "length": e - s}
        for s, e in merged[:max_ranges]
    ]


def _build_map_lookup(maps: list[MapDefinition]) -> list[tuple[int, int, MapDefinition, bool]]:
    spans: list[tuple[int, int, MapDefinition, bool]] = []
    for m in maps:
        _, elem_sz, _, _, _ = DTYPE_SPECS[(m.data_type, m.byte_order)]
        byte_len = max(1, m.rows * m.cols * elem_sz)
        spans.append((m.address, m.address + byte_len, m, False))
        for dup in m.duplicate_addresses:
            spans.append((dup, dup + byte_len, m, True))
    spans.sort(key=lambda item: item[0])
    return spans


def _match_span(
    spans: list[tuple[int, int, MapDefinition, bool]], start: int, end: int
) -> tuple[MapDefinition | None, bool]:
    for m_start, m_end, m, is_dup in spans:
        if m_end > start and m_start < end:
            return m, is_dup
    return None, False


def compare_buffers_detailed(
    buf_a: bytes,
    buf_b: bytes,
    maps: list[MapDefinition],
    compare_offset: int = 0,
    data_type: DataType = DataType.U16,
    byte_order: ByteOrder = ByteOrder.LOHI,
    max_zones: int = 500,
) -> tuple[int, list[DetailedDiffZone]]:
    """
    WinOLS Dual-Window comparison engine: compares A[addr] vs B[addr + compare_offset],
    correlating every difference block with known calibration maps & codeblock duplicates.
    """
    a_start_min = max(0, -compare_offset)
    a_end_max = min(len(buf_a), len(buf_b) - compare_offset)
    if a_end_max <= a_start_min:
        return 0, []

    b_start_min = a_start_min + compare_offset
    b_end_max = a_end_max + compare_offset

    arr_a = np.frombuffer(buf_a[a_start_min:a_end_max], dtype=np.uint8)
    arr_b = np.frombuffer(buf_b[b_start_min:b_end_max], dtype=np.uint8)
    diff_mask = arr_a != arr_b
    total_changed_bytes = int(np.sum(diff_mask))
    if total_changed_bytes == 0:
        return 0, []

    padded = np.concatenate(([False], diff_mask, [False]))
    changes = np.flatnonzero(padded[1:] != padded[:-1])
    starts = changes[0::2]
    ends = changes[1::2]

    merged: list[tuple[int, int]] = []
    for rel_s, rel_e in zip(starts.tolist(), ends.tolist()):
        abs_s = a_start_min + rel_s
        abs_e = a_start_min + rel_e
        if merged and abs_s - merged[-1][1] <= 4:
            merged[-1] = (merged[-1][0], abs_e)
        else:
            merged.append((abs_s, abs_e))

    spans = _build_map_lookup(maps)
    _, elem_sz, _, _, _ = DTYPE_SPECS[(data_type, byte_order)]

    zones: list[DetailedDiffZone] = []
    for idx, (s, e) in enumerate(merged[:max_zones]):
        cmp_s = s + compare_offset
        cmp_e = e + compare_offset
        changed_in_zone = int(
            np.sum(
                np.frombuffer(buf_a[s:e], dtype=np.uint8)
                != np.frombuffer(buf_b[cmp_s:cmp_e], dtype=np.uint8)
            )
        )
        hit_map, is_dup = _match_span(spans, s, e)

        aligned_s = (s // elem_sz) * elem_sz
        n_elems = max(1, min(64, math.ceil((e - aligned_s) / elem_sz)))
        vals_a = read_values_1d(buf_a, aligned_s, n_elems, data_type, byte_order)
        vals_b = read_values_1d(buf_b, max(0, aligned_s + compare_offset), n_elems, data_type, byte_order)
        common = min(len(vals_a), len(vals_b))
        max_delta = float(np.max(np.abs(vals_a[:common] - vals_b[:common]))) if common > 0 else 0.0

        m_name = ""
        m_cat = ""
        m_id = None
        if hit_map is not None:
            m_id = hit_map.id
            m_name = f"{hit_map.name} [Codeblock]" if is_dup else hit_map.name
            m_cat = hit_map.category

        zones.append(
            DetailedDiffZone(
                index=idx + 1,
                start=s,
                end=e,
                compare_start=cmp_s,
                length=e - s,
                changed_bytes=changed_in_zone,
                map_id=m_id,
                map_name=m_name,
                map_category=m_cat,
                preview_a=np.round(vals_a[:4], 3).tolist(),
                preview_b=np.round(vals_b[:4], 3).tolist(),
                max_abs_delta=round(max_delta, 4),
            )
        )

    return total_changed_bytes, zones


def apply_compare_patch(
    dst_a: bytearray,
    ori_a: bytes,
    src_b: bytes,
    ori_b: bytes,
    start_address: int,
    end_address: int,
    compare_offset: int = 0,
    mode: str = "copy_b_to_a",
    data_type: DataType = DataType.U16,
    byte_order: ByteOrder = ByteOrder.LOHI,
) -> int:
    """
    Patch/transfer a byte range or difference zone into working buffer A:
    - copy_b_to_a: A[s:e] = B[s+off : e+off]
    - restore_ori: A[s:e] = ORI_A[s:e]
    - delta_b_minus_ori: A_val += (B_val - ORI_B_val)
    - percent_b_vs_ori: A_val *= (B_val / ORI_B_val)
    """
    s = max(0, min(len(dst_a), start_address))
    e = max(s, min(len(dst_a), end_address))
    if e <= s:
        return 0

    if mode == "restore_ori":
        safe_e = min(e, len(ori_a))
        if safe_e <= s:
            return 0
        dst_a[s:safe_e] = ori_a[s:safe_e]
        return safe_e - s

    b_s = s + compare_offset
    b_e = e + compare_offset
    if b_s < 0 or b_e > len(src_b):
        raise ValueError("Диапазон во второй прошивке выходит за границы дампа с учётом сдвига.")

    if mode == "copy_b_to_a":
        dst_a[s:e] = src_b[b_s:b_e]
        return e - s

    np_dt, elem_sz, min_raw, max_raw, is_int = DTYPE_SPECS[(data_type, byte_order)]
    n_elems = (e - s) // elem_sz
    if n_elems <= 0:
        dst_a[s:e] = src_b[b_s:b_e]
        return e - s

    byte_span = n_elems * elem_sz
    arr_a = np.frombuffer(dst_a[s : s + byte_span], dtype=np_dt).astype(np.float64)
    arr_b = np.frombuffer(src_b[b_s : b_s + byte_span], dtype=np_dt).astype(np.float64)
    ref_ori = ori_b if b_s + byte_span <= len(ori_b) else ori_a
    ref_s = b_s if ref_ori is ori_b else s
    arr_ori = np.frombuffer(ref_ori[ref_s : ref_s + byte_span], dtype=np_dt).astype(np.float64)

    if mode == "percent_b_vs_ori":
        with np.errstate(divide="ignore", invalid="ignore"):
            ratio = np.where(np.abs(arr_ori) > 1e-9, arr_b / arr_ori, 1.0)
        res = np.where(np.abs(arr_ori) > 1e-9, arr_a * ratio, arr_a + (arr_b - arr_ori))
    else:
        res = arr_a + (arr_b - arr_ori)

    res = np.clip(res, min_raw, max_raw)
    if is_int:
        res = np.rint(res)
    dst_a[s : s + byte_span] = res.astype(np_dt).tobytes()
    return byte_span


def _parse_obd_dtc_word(token: str) -> int | None:
    t = token.strip().upper()
    if not t:
        return None
    m = re.fullmatch(r"([PCBU])([0-3])([0-9A-F]{3})", t)
    if m:
        prefix_map = {"P": 0x0, "C": 0x4, "B": 0x8, "U": 0xC}
        hi_nibble = prefix_map[m.group(1)] | int(m.group(2), 16)
        return (hi_nibble << 12) | int(m.group(3), 16)
    if t.startswith("0X"):
        val = int(t[2:], 16)
        return val if 0 <= val <= 0xFFFF else None
    if re.fullmatch(r"[0-9A-F]{4}", t):
        return int(t, 16)
    if t.isdigit():
        val = int(t, 10)
        return val if 0 <= val <= 0xFFFF else None
    return None


def _match_all_spans_with_coords(
    spans: list[tuple[int, int, MapDefinition, bool]], addr: int, b_len: int
) -> tuple[MapDefinition | None, bool, str, list[str]]:
    """
    Resolve all overlapping maps at [addr, addr + b_len), prioritizing user/A2L/Damos maps
    over scanner potential maps, and compute exact (Row, Col) matrix coordinates.
    """
    hits: list[tuple[MapDefinition, bool]] = []
    for m_start, m_end, m, is_dup in spans:
        if m_end > addr and m_start < addr + b_len:
            hits.append((m, is_dup))
    if not hits:
        return None, False, "", []

    hits.sort(key=lambda item: (1 if item[0].source == "scanner" else 0, item[0].address))
    primary_map, primary_dup = hits[0]
    base_addr = (
        next((d for d in primary_map.duplicate_addresses if d <= addr < d + 0x10000), primary_map.address)
        if primary_dup
        else primary_map.address
    )
    _, elem_sz, _, _, _ = DTYPE_SPECS[(primary_map.data_type, primary_map.byte_order)]
    elem_idx = max(0, (addr - base_addr) // max(1, elem_sz))
    if primary_map.layout == MatrixLayout.COL_MAJOR:
        r_idx = elem_idx % max(1, primary_map.rows)
        c_idx = elem_idx // max(1, primary_map.rows)
    else:
        r_idx = elem_idx // max(1, primary_map.cols)
        c_idx = elem_idx % max(1, primary_map.cols)
    pos_str = f"R{r_idx + 1}:C{c_idx + 1}"
    all_names = [f"{m.name}{' [CB]' if d else ''}" for m, d in hits]
    return primary_map, primary_dup, pos_str, all_names


def search_firmware(
    data: bytes,
    ori_data: bytes,
    maps: list[MapDefinition],
    query: str,
    mode: str = "dtc",
    data_type: DataType = DataType.U16,
    byte_order: ByteOrder = ByteOrder.LOHI,
    max_hits: int = 200,
    skip_bytes: int = 0,
) -> list[SearchHit]:
    """
    Universal WinOLS search across firmware binary (hardened against SkipBytes & overlap bugs):
    - dtc: OBD-II SAE J2012 P/C/B/U code or '/' alternatives ('P0400 / P0401')
    - values: numeric sequence with SkipBytes & '/' alternatives ('2300 / 2350' or '800 1000 1250')
    - hex: raw hex byte pattern with '??' wildcards, SkipBytes & '/' alternatives ('AA 11 / 11 AA')
    - ascii: case-insensitive ASCII string search with '/' alternatives
    """
    q_raw = query.strip()
    if not q_raw or not data:
        return []

    # Guard: strictly non-negative bounded skip_bytes -> step >= 1 (prevents infinite loops!)
    safe_skip = max(0, min(256, int(skip_bytes)))
    alternatives = [alt.strip() for alt in q_raw.split("/") if alt.strip()]
    if not alternatives:
        return []

    spans = _build_map_lookup(maps)
    raw_hits: list[tuple[int, int, str]] = []

    for q in alternatives:
        if mode == "dtc":
            code_u16 = _parse_obd_dtc_word(q)
            if code_u16 is None:
                raise ValueError(
                    "Введите корректный код ошибки DTC (например: P0400, P0234, P0400 / P0401 или 0400)."
                )
            np_dt = "<u2" if byte_order == ByteOrder.LOHI else ">u2"
            for shift in (0, 1):
                usable = ((len(data) - shift) // 2) * 2
                if usable <= 0:
                    continue
                words = np.frombuffer(data[shift : shift + usable], dtype=np_dt)
                matches = np.flatnonzero(words == code_u16)
                for idx in matches.tolist():
                    addr = shift + idx * 2
                    raw_hits.append((addr, 2, f"{q.upper()} (0x{code_u16:04X})"))

        elif mode == "values":
            tokens = [tok.replace(",", ".") for tok in re.split(r"[\s;]+", q) if tok]
            target_vals = [float(tok) for tok in tokens]
            if not target_vals:
                continue
            np_dt, elem_sz, _, _, is_int = DTYPE_SPECS[(data_type, byte_order)]
            pat_len = len(target_vals)
            byte_stride = elem_sz + safe_skip  # strictly >= 1
            total_span_bytes = (pat_len - 1) * byte_stride + elem_sz
            if len(data) < total_span_bytes:
                continue

            if safe_skip == 0:
                for shift in range(elem_sz):
                    usable = ((len(data) - shift) // elem_sz) * elem_sz
                    n_total = usable // elem_sz
                    if n_total < pat_len:
                        continue
                    arr = np.frombuffer(data[shift : shift + usable], dtype=np_dt).astype(np.float64)
                    win_cnt = n_total - pat_len + 1
                    mask = np.ones(win_cnt, dtype=bool)
                    for k, tv in enumerate(target_vals):
                        tol = 1e-6 if is_int else max(1e-3, abs(tv) * 1e-4)
                        mask &= np.abs(arr[k : k + win_cnt] - tv) <= tol
                        if not np.any(mask):
                            break
                    for idx in np.flatnonzero(mask).tolist():
                        addr = shift + idx * elem_sz
                        matched_slice = arr[idx : idx + pat_len]
                        label = ", ".join(str(int(round(v))) if is_int else f"{v:.3f}" for v in matched_slice)
                        raw_hits.append((addr, pat_len * elem_sz, label))
            else:
                # Strided SkipBytes search across every valid starting byte offset
                max_start = len(data) - total_span_bytes
                first_tv = target_vals[0]
                tol0 = 1e-6 if is_int else max(1e-3, abs(first_tv) * 1e-4)
                for shift in range(elem_sz):
                    usable = ((len(data) - shift) // elem_sz) * elem_sz
                    arr0 = np.frombuffer(data[shift : shift + usable], dtype=np_dt).astype(np.float64)
                    cand_idxs = np.flatnonzero(np.abs(arr0 - first_tv) <= tol0).tolist()
                    for c_idx in cand_idxs:
                        start_addr = shift + c_idx * elem_sz
                        if start_addr > max_start:
                            break
                        ok = True
                        vals_hit: list[float] = []
                        for k, tv in enumerate(target_vals):
                            off = start_addr + k * byte_stride
                            v = float(np.frombuffer(data[off : off + elem_sz], dtype=np_dt)[0])
                            tol = 1e-6 if is_int else max(1e-3, abs(tv) * 1e-4)
                            if abs(v - tv) > tol:
                                ok = False
                                break
                            vals_hit.append(v)
                        if ok:
                            label = ", ".join(
                                str(int(round(v))) if is_int else f"{v:.3f}" for v in vals_hit
                            )
                            raw_hits.append((start_addr, total_span_bytes, f"{label} [Skip={safe_skip}]"))

        elif mode == "hex":
            cleaned = re.sub(r"0x", "", q, flags=re.IGNORECASE)
            tokens = [t for t in re.split(r"[\s,\-]+", cleaned) if t]
            if len(tokens) == 1 and len(tokens[0]) > 2 and len(tokens[0]) % 2 == 0:
                tokens = [tokens[0][i : i + 2] for i in range(0, len(tokens[0]), 2)]
            pattern: list[int | None] = []
            for tok in tokens:
                if tok in {"??", "**", "?"}:
                    pattern.append(None)
                else:
                    pattern.append(int(tok, 16) & 0xFF)
            plen = len(pattern)
            byte_stride = 1 + safe_skip  # strictly >= 1
            span_bytes = (plen - 1) * byte_stride + 1 if plen > 0 else 0
            if plen == 0 or len(data) < span_bytes:
                continue
            arr_u8 = np.frombuffer(data, dtype=np.uint8)
            win_cnt = len(data) - span_bytes + 1
            mask = np.ones(win_cnt, dtype=bool)
            for k, bval in enumerate(pattern):
                if bval is not None:
                    pos_off = k * byte_stride
                    mask &= arr_u8[pos_off : pos_off + win_cnt] == bval
                    if not np.any(mask):
                        break
            for addr in np.flatnonzero(mask).tolist():
                sampled = [data[addr + k * byte_stride] for k in range(plen)]
                hex_str = " ".join(f"{b:02X}" for b in sampled)
                raw_hits.append((addr, span_bytes, hex_str))

        elif mode == "ascii":
            needle = q.lower().encode("ascii", errors="ignore")
            if not needle:
                continue
            hay = data.lower()
            pos = 0
            while len(raw_hits) < max_hits:
                found = hay.find(needle, pos)
                if found == -1:
                    break
                snippet = data[found : found + len(needle)].decode("ascii", errors="replace")
                raw_hits.append((found, len(needle), snippet))
                pos = found + 1

    raw_hits.sort(key=lambda x: x[0])

    results: list[SearchHit] = []
    seen_addrs: set[int] = set()
    for addr, b_len, label in raw_hits:
        if addr in seen_addrs:
            continue
        seen_addrs.add(addr)
        ctx_start = max(0, addr - 4)
        ctx_end = min(len(data), addr + min(24, b_len) + 8)
        ctx_hex = " ".join(f"{b:02X}" for b in data[ctx_start:ctx_end])
        hit_map, is_dup, pos_str, all_overlaps = _match_all_spans_with_coords(spans, addr, b_len)
        is_mod = (
            addr + b_len <= len(ori_data) and data[addr : addr + b_len] != ori_data[addr : addr + b_len]
        )
        results.append(
            SearchHit(
                address=addr,
                length_bytes=b_len,
                matched_text=label,
                context_hex=ctx_hex,
                map_id=hit_map.id if hit_map else None,
                map_name=(f"{hit_map.name} [Codeblock]" if is_dup else hit_map.name) if hit_map else "",
                map_position=pos_str,
                overlapping_maps=all_overlaps,
                is_modified_vs_ori=is_mod,
            )
        )
        if len(results) >= max_hits:
            break

    return results
