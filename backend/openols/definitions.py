"""Universal map definition importers & exporters: ASAM .a2l, WinOLS .dam, TunerPro .xdf, and OpenOLS MapPack .json."""

from __future__ import annotations

import csv
import gzip
import io
import json
import re
import uuid
import xml.etree.ElementTree as ET
from typing import Any

from .models import (
    AxisDefinition,
    AxisSource,
    ByteOrder,
    DataType,
    FormulaSpec,
    MapDefinition,
    MatrixLayout,
)

A2L_DTYPE_MAP: dict[str, tuple[DataType, int]] = {
    "UBYTE": (DataType.U8, 1),
    "SBYTE": (DataType.I8, 1),
    "UWORD": (DataType.U16, 2),
    "SWORD": (DataType.I16, 2),
    "ULONG": (DataType.U32, 4),
    "SLONG": (DataType.I32, 4),
    "A_UINT64": (DataType.U32, 4),
    "FLOAT32_IEEE": (DataType.F32, 4),
}


def import_definitions_from_bytes(
    raw_bytes: bytes,
    filename: str,
    firmware_len: int,
    base_address: int = 0,
    address_offset: int = 0,
    default_byte_order: ByteOrder = ByteOrder.LOHI,
) -> list[MapDefinition]:
    """Universal dispatcher for .kp, .csv, .a2l, .dam, .dcm, .xdf, and .json definition packs."""
    ext = filename.lower().rsplit(".", 1)[-1] if "." in filename else ""
    if ext == "kp" or raw_bytes.startswith(b"OPENOLS_KP_V1"):
        maps = parse_mappack_kp(raw_bytes, default_byte_order=default_byte_order)
    else:
        text = _decode_definition_text(raw_bytes)
        if ext == "xdf" or "<XDFFORMAT" in text[:1000].upper():
            maps = parse_xdf(text, default_byte_order=default_byte_order)
        elif ext == "json" or text.lstrip().startswith(("{", "[")):
            maps = parse_mappack_json(text)
        elif ext == "csv":
            maps = parse_mappack_csv(text, default_byte_order=default_byte_order)
        elif ext == "dcm" or "KONSERVIERUNG_FORMAT" in text[:1000].upper():
            maps = parse_inca_dcm(text, default_byte_order=default_byte_order)
        elif ext == "dam" and "/begin CHARACTERISTIC" not in text:
            maps = parse_damos_classic(text, default_byte_order=default_byte_order)
        else:
            maps = parse_a2l(text, default_byte_order=default_byte_order)

    return normalize_map_addresses(
        maps,
        firmware_len=firmware_len,
        base_address=base_address,
        manual_offset=address_offset,
    )


def _decode_definition_text(raw_bytes: bytes) -> str:
    for enc in ("utf-8-sig", "utf-8", "cp1251", "latin-1"):
        try:
            return raw_bytes.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw_bytes.decode("latin-1", errors="ignore")


def normalize_map_addresses(
    maps: list[MapDefinition],
    firmware_len: int,
    base_address: int = 0,
    manual_offset: int = 0,
) -> list[MapDefinition]:
    """
    Aligns MCU virtual addresses (e.g., TriCore 0x80000000, STM/ARM 0x08000000, MPC5xx)
    into the loaded binary buffer [0 .. firmware_len) and applies optional manual_offset.
    """
    if not maps or firmware_len <= 0:
        return maps

    # Determine automatic MCU flash base if addresses exceed firmware_len
    sample_addrs = [m.address for m in maps if m.address > 0]
    inferred_base = base_address
    if inferred_base == 0 and sample_addrs:
        min_a = min(sample_addrs)
        if min_a >= firmware_len:
            # Check common MCU flash base masks (0x80000000, 0xA0000000, 0x08000000, 0x00400000, etc.)
            for candidate in (0x80000000, 0xA0000000, 0x08000000, 0x01000000, 0x00800000, 0x00400000, 0x00100000, 0x00080000):
                if min_a >= candidate and (min_a - candidate) < firmware_len:
                    inferred_base = candidate
                    break
            else:
                # Align down to nearest 64KB boundary
                inferred_base = min_a & ~0xFFFF

    valid_maps: list[MapDefinition] = []
    for m in maps:
        adj_addr = m.address - inferred_base + manual_offset
        if adj_addr < 0 or adj_addr >= firmware_len:
            # Try modulo firmware_len if high segment bit was set
            masked = (m.address & (firmware_len - 1)) + manual_offset if (firmware_len & (firmware_len - 1)) == 0 else -1
            if 0 <= masked < firmware_len:
                adj_addr = masked
            else:
                continue

        m.address = adj_addr
        for ax in (m.x_axis, m.y_axis):
            if ax.source == AxisSource.ADDRESS and ax.address is not None:
                ax_adj = ax.address - inferred_base + manual_offset
                if 0 <= ax_adj < firmware_len:
                    ax.address = ax_adj
                else:
                    ax.source = AxisSource.INDEX
                    ax.address = None

        valid_maps.append(m)

    return valid_maps


# ============================================================================
# 1. ASAM MCD-2 MC (.a2l) Parser
# ============================================================================

def _strip_c_comments(text: str) -> str:
    return re.sub(r"/\*[\s\S]*?\*/", " ", text)


def _extract_a2l_blocks(text: str, block_type: str) -> list[str]:
    """Iterative stack-safe extractor for `/begin <block_type> ... /end <block_type>`."""
    results: list[str] = []
    start_tag = f"/begin {block_type}"
    end_tag = f"/end {block_type}"
    idx = 0
    n = len(text)
    while idx < n:
        pos = text.find(start_tag, idx)
        if pos == -1:
            break
        # Ensure word boundary after start_tag
        after = pos + len(start_tag)
        if after < n and not text[after].isspace():
            idx = after
            continue
        end_pos = text.find(end_tag, after)
        if end_pos == -1:
            break
        results.append(text[after:end_pos].strip())
        idx = end_pos + len(end_tag)
    return results


def _tokenize_a2l_header(body: str, max_tokens: int = 12) -> list[str]:
    """Tokenize the top of an A2L block preserving quoted strings."""
    tokens: list[str] = []
    for m in re.finditer(r'"((?:\\.|[^"\\])*)"|(\S+)', body):
        if m.group(1) is not None:
            tokens.append(m.group(1))
        else:
            tok = m.group(2)
            if tok == "/begin":
                break
            tokens.append(tok)
        if len(tokens) >= max_tokens:
            break
    return tokens


def _parse_int_auto(val: str) -> int:
    s = val.strip()
    if s.lower().startswith("0x"):
        return int(s, 16)
    return int(float(s))


def _formula_from_rat_func(coeffs: tuple[float, float, float, float, float, float]) -> FormulaSpec:
    """
    Convert ASAM RAT_FUNC (a, b, c, d, e, f) where raw = (a*phys^2 + b*phys + c)/(d*phys^2 + e*phys + f)
    into clean linear factor/offset whenever a=0, d=0, e=0, b!=0; otherwise retain rational evaluation.
    """
    a, b, c, d, e, f = coeffs
    if abs(a) < 1e-15 and abs(d) < 1e-15 and abs(e) < 1e-15 and abs(b) > 1e-15:
        factor = f / b
        offset = -c / b
        prec = 3 if abs(factor) < 0.05 else (2 if abs(factor) < 0.5 else 1)
        return FormulaSpec(factor=factor, offset=offset, is_rational=False, coeffs=coeffs, precision=prec)
    return FormulaSpec(factor=1.0, offset=0.0, is_rational=True, coeffs=coeffs, precision=2)


def parse_a2l(text: str, default_byte_order: ByteOrder = ByteOrder.LOHI) -> list[MapDefinition]:
    """Parse ASAM MCD-2 MC (.a2l) definitions into universal MapDefinition objects."""
    clean = _strip_c_comments(text)

    # Check global MOD_COMMON BYTE_ORDER
    mod_common_blocks = _extract_a2l_blocks(clean, "MOD_COMMON")
    if mod_common_blocks:
        if "MSB_FIRST" in mod_common_blocks[0]:
            default_byte_order = ByteOrder.HILO
        elif "MSB_LAST" in mod_common_blocks[0]:
            default_byte_order = ByteOrder.LOHI

    # 1. Parse COMPU_METHOD
    compu_methods: dict[str, tuple[FormulaSpec, str]] = {}
    for blk in _extract_a2l_blocks(clean, "COMPU_METHOD"):
        toks = _tokenize_a2l_header(blk, max_tokens=7)
        if len(toks) < 3:
            continue
        cm_name = toks[0]
        cm_type = toks[2].upper()
        unit = toks[4] if len(toks) >= 5 else ""
        spec = FormulaSpec()

        if cm_type == "RAT_FUNC":
            m_c = re.search(
                r"\bCOEFFS\s+([+-]?[\d.eE+-]+)\s+([+-]?[\d.eE+-]+)\s+([+-]?[\d.eE+-]+)\s+([+-]?[\d.eE+-]+)\s+([+-]?[\d.eE+-]+)\s+([+-]?[\d.eE+-]+)",
                blk,
            )
            if m_c:
                c6 = tuple(float(m_c.group(i)) for i in range(1, 7))
                spec = _formula_from_rat_func(c6)  # type: ignore[arg-type]
        elif cm_type == "LINEAR":
            m_l = re.search(r"\bCOEFFS_LINEAR\s+([+-]?[\d.eE+-]+)\s+([+-]?[\d.eE+-]+)", blk)
            if m_l:
                slope = float(m_l.group(1))
                offs = float(m_l.group(2))
                prec = 3 if abs(slope) < 0.05 else (2 if abs(slope) < 0.5 else 1)
                spec = FormulaSpec(factor=slope, offset=offs, precision=prec)

        compu_methods[cm_name] = (spec, unit)

    # 2. Parse RECORD_LAYOUT
    record_layouts: dict[str, dict[str, Any]] = {}
    for blk in _extract_a2l_blocks(clean, "RECORD_LAYOUT"):
        toks = _tokenize_a2l_header(blk, max_tokens=2)
        if not toks:
            continue
        rl_name = toks[0]
        info: dict[str, Any] = {
            "dtype": DataType.U16,
            "elem_size": 2,
            "layout": MatrixLayout.ROW_MAJOR,
            "byte_order": default_byte_order,
            "has_embedded_x": False,
            "has_embedded_y": False,
            "x_dtype": DataType.U16,
            "y_dtype": DataType.U16,
            "no_pts_x_size": 0,
            "no_pts_y_size": 0,
        }
        if "MSB_FIRST" in blk:
            info["byte_order"] = ByteOrder.HILO
        elif "MSB_LAST" in blk:
            info["byte_order"] = ByteOrder.LOHI

        m_fnc = re.search(r"\bFNC_VALUES\s+\d+\s+(\w+)\s+(\w+)", blk)
        if m_fnc:
            dt_str, dir_str = m_fnc.group(1).upper(), m_fnc.group(2).upper()
            if dt_str in A2L_DTYPE_MAP:
                info["dtype"], info["elem_size"] = A2L_DTYPE_MAP[dt_str]
            if "COLUMN" in dir_str:
                info["layout"] = MatrixLayout.COL_MAJOR

        m_ax_x = re.search(r"\bAXIS_PTS_X\s+\d+\s+(\w+)", blk)
        if m_ax_x and m_ax_x.group(1).upper() in A2L_DTYPE_MAP:
            info["has_embedded_x"] = True
            info["x_dtype"] = A2L_DTYPE_MAP[m_ax_x.group(1).upper()][0]

        m_ax_y = re.search(r"\bAXIS_PTS_Y\s+\d+\s+(\w+)", blk)
        if m_ax_y and m_ax_y.group(1).upper() in A2L_DTYPE_MAP:
            info["has_embedded_y"] = True
            info["y_dtype"] = A2L_DTYPE_MAP[m_ax_y.group(1).upper()][0]

        m_nx = re.search(r"\bNO_AXIS_PTS_X\s+\d+\s+(\w+)", blk)
        if m_nx and m_nx.group(1).upper() in A2L_DTYPE_MAP:
            info["no_pts_x_size"] = A2L_DTYPE_MAP[m_nx.group(1).upper()][1]

        m_ny = re.search(r"\bNO_AXIS_PTS_Y\s+\d+\s+(\w+)", blk)
        if m_ny and m_ny.group(1).upper() in A2L_DTYPE_MAP:
            info["no_pts_y_size"] = A2L_DTYPE_MAP[m_ny.group(1).upper()][1]

        record_layouts[rl_name] = info

    # 3. Parse shared AXIS_PTS
    shared_axes: dict[str, AxisDefinition] = {}
    for blk in _extract_a2l_blocks(clean, "AXIS_PTS"):
        toks = _tokenize_a2l_header(blk, max_tokens=10)
        if len(toks) < 7:
            continue
        ax_name = toks[0]
        ax_desc = toks[1]
        try:
            ax_addr = _parse_int_auto(toks[2])
        except ValueError:
            continue
        rl_ref = toks[4]
        conv_ref = toks[6]
        max_pts = _parse_int_auto(toks[7]) if len(toks) >= 8 and toks[7].lstrip("+-").isdigit() else 16

        rl = record_layouts.get(rl_ref, {})
        ax_dtype = rl.get("x_dtype", rl.get("dtype", DataType.U16))
        ax_order = rl.get("byte_order", default_byte_order)
        # Skip leading NO_AXIS_PTS_X count word if deposit layout stores count before breakpoints
        data_offset = rl.get("no_pts_x_size", 0)
        formula, unit = compu_methods.get(conv_ref, (FormulaSpec(), ""))

        shared_axes[ax_name] = AxisDefinition(
            name=ax_desc or ax_name,
            unit=unit,
            length=max(1, max_pts),
            source=AxisSource.ADDRESS,
            address=ax_addr + data_offset,
            data_type=ax_dtype,
            byte_order=ax_order,
            formula=formula,
        )

    # 4. Parse GROUP / FUNCTION categories if available
    char_to_category: dict[str, str] = {}
    for g_type in ("GROUP", "FUNCTION"):
        for blk in _extract_a2l_blocks(clean, g_type):
            gtoks = _tokenize_a2l_header(blk, max_tokens=3)
            if not gtoks:
                continue
            gname = gtoks[1] if len(gtoks) > 1 and gtoks[1] else gtoks[0]
            for sub in _extract_a2l_blocks(blk, "REF_CHARACTERISTIC") + _extract_a2l_blocks(blk, "DEF_CHARACTERISTIC"):
                for cname in sub.split():
                    char_to_category[cname] = gname

    # 5. Parse CHARACTERISTIC
    maps: list[MapDefinition] = []
    for blk in _extract_a2l_blocks(clean, "CHARACTERISTIC"):
        toks = _tokenize_a2l_header(blk, max_tokens=10)
        if len(toks) < 6:
            continue
        c_name = toks[0]
        c_desc = toks[1]
        c_type = toks[2].upper()
        try:
            c_addr = _parse_int_auto(toks[3])
        except ValueError:
            continue
        rl_name = toks[4]
        conv_name = toks[6] if len(toks) >= 7 else ""
        min_p = float(toks[7]) if len(toks) >= 9 and _is_float(toks[7]) else None
        max_p = float(toks[8]) if len(toks) >= 9 and _is_float(toks[8]) else None

        rl = record_layouts.get(rl_name, {})
        dtype: DataType = rl.get("dtype", DataType.U16)
        layout: MatrixLayout = rl.get("layout", MatrixLayout.ROW_MAJOR)
        byte_order: ByteOrder = rl.get("byte_order", default_byte_order)
        if "MSB_FIRST" in blk:
            byte_order = ByteOrder.HILO
        elif "MSB_LAST" in blk:
            byte_order = ByteOrder.LOHI

        formula, unit = compu_methods.get(conv_name, (FormulaSpec(), ""))

        # Parse AXIS_DESCR sub-blocks
        axis_blocks = _extract_a2l_blocks(blk, "AXIS_DESCR")
        parsed_axes: list[AxisDefinition] = []
        for ax_blk in axis_blocks:
            atoks = _tokenize_a2l_header(ax_blk, max_tokens=7)
            if len(atoks) < 4:
                continue
            attr = atoks[0].upper()  # STD_AXIS, COM_AXIS, FIX_AXIS, CURVE_AXIS
            inp_qty = atoks[1]
            ax_conv = atoks[2]
            max_pts = _parse_int_auto(atoks[3])
            ax_form, ax_unit = compu_methods.get(ax_conv, (FormulaSpec(), ""))

            if attr == "COM_AXIS":
                m_ref = re.search(r"\bAXIS_PTS_REF\s+(\S+)", ax_blk)
                if m_ref and m_ref.group(1) in shared_axes:
                    ref_ax = shared_axes[m_ref.group(1)].model_copy(deep=True)
                    ref_ax.length = max_pts
                    if inp_qty and inp_qty != "NO_INPUT_QUANTITY":
                        ref_ax.name = inp_qty
                    parsed_axes.append(ref_ax)
                    continue

            if attr == "FIX_AXIS":
                fixed_vals: list[float] = []
                m_dist = re.search(r"\bFIX_AXIS_PAR_DIST\s+([+-]?[\d.eE+-]+)\s+([+-]?[\d.eE+-]+)\s+(\d+)", ax_blk)
                m_shift = re.search(r"\bFIX_AXIS_PAR\s+([+-]?[\d.eE+-]+)\s+([+-]?[\d.eE+-]+)\s+(\d+)", ax_blk)
                if m_dist:
                    off_v, dist_v, cnt_v = float(m_dist.group(1)), float(m_dist.group(2)), int(m_dist.group(3))
                    fixed_vals = [ax_form.raw_to_phys(off_v + i * dist_v) for i in range(cnt_v)]
                elif m_shift:
                    off_v, sh_v, cnt_v = float(m_shift.group(1)), float(m_shift.group(2)), int(m_shift.group(3))
                    step = 2.0 ** sh_v
                    fixed_vals = [ax_form.raw_to_phys(off_v + i * step) for i in range(cnt_v)]
                else:
                    list_blks = _extract_a2l_blocks(ax_blk, "FIX_AXIS_PAR_LIST")
                    if list_blks:
                        fixed_vals = [float(x) for x in list_blks[0].split() if _is_float(x)]

                parsed_axes.append(
                    AxisDefinition(
                        name=inp_qty if inp_qty != "NO_INPUT_QUANTITY" else "Axis",
                        unit=ax_unit,
                        length=max(1, max_pts),
                        source=AxisSource.FIXED if fixed_vals else AxisSource.INDEX,
                        fixed_values=fixed_vals,
                        formula=ax_form,
                    )
                )
            else:
                # STD_AXIS (embedded inside characteristic record)
                parsed_axes.append(
                    AxisDefinition(
                        name=inp_qty if inp_qty != "NO_INPUT_QUANTITY" else "Axis",
                        unit=ax_unit,
                        length=max(1, max_pts),
                        source=AxisSource.INDEX,
                        data_type=dtype,
                        byte_order=byte_order,
                        formula=ax_form,
                    )
                )

        # Compute embedded record offsets when STD_AXIS breakpoints precede FNC_VALUES
        data_addr = c_addr
        rows = 1
        cols = 1
        dims: int = 1
        x_axis = AxisDefinition(name="Column", length=1)
        y_axis = AxisDefinition(name="Row", length=1)

        if c_type == "VALUE":
            dims = 1
            rows, cols = 1, 1
        elif c_type in ("VAL_BLK", "ASCII"):
            m_mat = re.search(r"\bMATRIX_DIM\s+(\d+)(?:\s+(\d+))?", blk)
            m_num = re.search(r"\bNUMBER\s+(\d+)", blk)
            if m_mat:
                cols = max(1, int(m_mat.group(1)))
                rows = max(1, int(m_mat.group(2))) if m_mat.group(2) else 1
            elif m_num:
                cols = max(1, int(m_num.group(1)))
            dims = 3 if rows > 1 and cols > 1 else (2 if cols > 1 else 1)
            x_axis.length = cols
            y_axis.length = rows
        elif c_type == "CURVE":
            dims = 2
            if parsed_axes:
                x_axis = parsed_axes[0]
                cols = x_axis.length
                if rl.get("has_embedded_x") and x_axis.source == AxisSource.INDEX:
                    cnt_sz = rl.get("no_pts_x_size", 0)
                    ax_elem_sz = _dtype_byte_size(rl.get("x_dtype", dtype))
                    x_axis.source = AxisSource.ADDRESS
                    x_axis.address = c_addr + cnt_sz
                    x_axis.data_type = rl.get("x_dtype", dtype)
                    data_addr = c_addr + cnt_sz + cols * ax_elem_sz
        elif c_type == "MAP":
            dims = 3
            if len(parsed_axes) >= 1:
                x_axis = parsed_axes[0]
                cols = x_axis.length
            if len(parsed_axes) >= 2:
                y_axis = parsed_axes[1]
                rows = y_axis.length

            cursor = c_addr
            if rl.get("has_embedded_x") and x_axis.source == AxisSource.INDEX:
                cursor += rl.get("no_pts_x_size", 0)
                x_axis.source = AxisSource.ADDRESS
                x_axis.address = cursor
                x_axis.data_type = rl.get("x_dtype", dtype)
                cursor += cols * _dtype_byte_size(x_axis.data_type)
            if rl.get("has_embedded_y") and y_axis.source == AxisSource.INDEX:
                cursor += rl.get("no_pts_y_size", 0)
                y_axis.source = AxisSource.ADDRESS
                y_axis.address = cursor
                y_axis.data_type = rl.get("y_dtype", dtype)
                cursor += rows * _dtype_byte_size(y_axis.data_type)
            data_addr = cursor

        category = char_to_category.get(c_name) or _infer_category_from_name(f"{c_name} {c_desc}")
        display_name = f"{c_name} — {c_desc}" if c_desc and c_desc != c_name else c_name

        maps.append(
            MapDefinition(
                id=f"a2l_{c_name}_{data_addr:X}",
                name=display_name[:110],
                category=category,
                description=c_desc,
                unit=unit,
                dimensions=dims,  # type: ignore[arg-type]
                address=data_addr,
                rows=rows,
                cols=cols,
                layout=layout,
                data_type=dtype,
                byte_order=byte_order,
                formula=formula,
                x_axis=x_axis,
                y_axis=y_axis,
                min_phys=min_p,
                max_phys=max_p,
                source="a2l",
            )
        )

    return maps


# ============================================================================
# 2. Classic WinOLS Damos (.dam) Parser
# ============================================================================

def parse_damos_classic(text: str, default_byte_order: ByteOrder = ByteOrder.LOHI) -> list[MapDefinition]:
    """
    Parse classic Bosch/Siemens .dam calibration definition files (key/slash delimited records).
    Supports KENNFELD (3D map), KENNLINIE (2D curve), FESTWERT (1D value), and STUETZSTELLENVERTEILUNG.
    """
    maps: list[MapDefinition] = []
    # Match blocks starting with /KF (Kennfeld), /KL (Kennlinie), /FW (Festwert) or CSV-like DAM lines
    lines = [ln.strip() for ln in text.splitlines() if ln.strip() and not ln.strip().startswith(";")]
    i = 0
    while i < len(lines):
        ln = lines[i]
        m_hdr = re.match(
            r"^(?:/?(KENNFELD|KENNLINIE|FESTWERT|KF|KL|FW))\s+([\w.\-]+)(?:\s*,\s*\"?([^,\"]+)\"?)?",
            ln,
            re.IGNORECASE,
        )
        if m_hdr:
            kind = m_hdr.group(1).upper()
            ident = m_hdr.group(2)
            desc = (m_hdr.group(3) or "").strip()
            block_lines = [ln]
            i += 1
            while i < len(lines) and not re.match(r"^/?(KENNFELD|KENNLINIE|FESTWERT|KF|KL|FW|END)\b", lines[i], re.I):
                block_lines.append(lines[i])
                i += 1
            block = "\n".join(block_lines)

            m_addr = re.search(r"(?:ADR|ADDRESS|ECU_ADDR|\$)\s*[:=]?\s*(?:0x|\$)?([0-9A-Fa-f]{4,8})\b", block, re.I)
            if not m_addr:
                continue
            addr = int(m_addr.group(1), 16)
            m_dim = re.search(r"(?:DIM|SIZE|GR)\s*[:=]?\s*(\d+)(?:\s*[xX,\s]\s*(\d+))?", block, re.I)
            cols = int(m_dim.group(1)) if m_dim else (16 if kind in ("KENNFELD", "KF") else (8 if kind in ("KENNLINIE", "KL") else 1))
            rows = int(m_dim.group(2)) if (m_dim and m_dim.group(2)) else (12 if kind in ("KENNFELD", "KF") else 1)
            dims = 3 if rows > 1 and cols > 1 else (2 if cols > 1 else 1)

            m_fac = re.search(r"(?:FAC|FAKTOR|FACTOR)\s*[:=]?\s*([+-]?[\d.eE+-]+)", block, re.I)
            m_off = re.search(r"(?:OFF|OFFSET)\s*[:=]?\s*([+-]?[\d.eE+-]+)", block, re.I)
            m_unit = re.search(r"(?:EINHEIT_W|UNIT)\s*[:=]?\s*\"?([^\";\r\n]+)\"?", block, re.I)

            factor = float(m_fac.group(1)) if m_fac else 1.0
            offset = float(m_off.group(1)) if m_off else 0.0
            unit = m_unit.group(1).strip() if m_unit else ""
            dtype = DataType.U8 if re.search(r"\b(BYTE|UBYTE|8BIT)\b", block, re.I) else DataType.U16

            maps.append(
                MapDefinition(
                    id=f"dam_{ident}_{addr:X}",
                    name=f"{ident} — {desc}" if desc else ident,
                    category=_infer_category_from_name(f"{ident} {desc}"),
                    description=desc,
                    unit=unit,
                    dimensions=dims,  # type: ignore[arg-type]
                    address=addr,
                    rows=rows,
                    cols=cols,
                    data_type=dtype,
                    byte_order=default_byte_order,
                    formula=FormulaSpec(factor=factor, offset=offset),
                    x_axis=AxisDefinition(name="X", length=cols),
                    y_axis=AxisDefinition(name="Y", length=rows),
                    source="damos",
                )
            )
            continue
        i += 1
    return maps


# ============================================================================
# 3. TunerPro (.xdf) XML Importer & Exporter
# ============================================================================

def _parse_xdf_math(equation: str) -> FormulaSpec:
    """
    Safely deduce FormulaSpec from TunerPro XDF <MATH equation="..."> expressions
    by sampling X=0, X=100, X=1000 (handles linear & reciprocal equations cleanly).
    """
    expr = equation.strip().upper().replace(",", ".")
    if not expr or expr == "X":
        return FormulaSpec(factor=1.0, offset=0.0, precision=2)

    def _eval_at(x_val: float) -> float:
        safe_env = {"X": x_val, "ABS": abs}
        cleaned = re.sub(r"[^0-9X+\-*/(). ]", "", expr)
        return float(eval(cleaned, {"__builtins__": {}}, safe_env))  # noqa: S307

    try:
        y0 = _eval_at(0.0)
        y1 = _eval_at(1.0)
        y100 = _eval_at(100.0)
        slope1 = y1 - y0
        slope100 = (y100 - y0) / 100.0
        if abs(slope1 - slope100) < 1e-6:
            prec = 3 if abs(slope1) < 0.05 else (2 if abs(slope1) < 0.5 else 1)
            return FormulaSpec(factor=slope1, offset=y0, precision=prec)
    except Exception:
        pass
    return FormulaSpec(factor=1.0, offset=0.0, precision=2)


def _xdf_embedded_to_dtype(emb: ET.Element | None, default_order: ByteOrder) -> tuple[int, DataType, ByteOrder, MatrixLayout]:
    if emb is None:
        return 0, DataType.U16, default_order, MatrixLayout.ROW_MAJOR

    addr_str = emb.attrib.get("mmedaddress", "0x0")
    addr = _parse_int_auto(addr_str)
    bits = int(emb.attrib.get("mmedelementsizebits", "16"))
    flags = _parse_int_auto(emb.attrib.get("mmedtypeflags", "0"))
    # TunerPro flags: bit 0 (0x01) = signed, bit 1 (0x02) = LSB first (Little-Endian!), bit 2 (0x04) = column-major, 0x10000 = float
    is_signed = bool(flags & 0x01)
    # Note: In XDF, if mmedtypeflags specifies endianness, bit 1 set = Little Endian, unset = Big Endian (unless header overrides)
    has_flag_attr = "mmedtypeflags" in emb.attrib
    order = (ByteOrder.LOHI if (flags & 0x02) else ByteOrder.HILO) if has_flag_attr else default_order
    layout = MatrixLayout.COL_MAJOR if (flags & 0x04) else MatrixLayout.ROW_MAJOR
    is_float = bool(flags & 0x10000)

    if is_float or bits == 32 and "float" in emb.attrib.get("mmedtype", "").lower():
        dtype = DataType.F32
    elif bits <= 8:
        dtype = DataType.I8 if is_signed else DataType.U8
    elif bits <= 16:
        dtype = DataType.I16 if is_signed else DataType.U16
    else:
        dtype = DataType.I32 if is_signed else DataType.U32

    return addr, dtype, order, layout


def parse_xdf(xml_text: str, default_byte_order: ByteOrder = ByteOrder.LOHI) -> list[MapDefinition]:
    """Parse TunerPro .xdf XML calibration definitions (XDFTABLE, XDFCONSTANT, XDFFLAG)."""
    root = ET.fromstring(xml_text.strip())
    base_offset = 0
    categories: dict[str, str] = {}

    header = root.find("XDFHEADER")
    if header is not None:
        bo_el = header.find("BASEOFFSET")
        if bo_el is not None:
            bo_val = _parse_int_auto(bo_el.attrib.get("offset", "0"))
            subtract = bo_el.attrib.get("subtract", "0") == "1"
            base_offset = -bo_val if subtract else bo_val

        deftitle = header.find("defaults")
        if deftitle is not None and deftitle.attrib.get("lsbfirst") == "1":
            default_byte_order = ByteOrder.LOHI
        elif deftitle is not None and deftitle.attrib.get("lsbfirst") == "0":
            default_byte_order = ByteOrder.HILO

        for cat_el in header.findall("CATEGORY"):
            idx = cat_el.attrib.get("index", "")
            cname = cat_el.attrib.get("name", "")
            if idx and cname:
                categories[idx.lower()] = cname

    maps: list[MapDefinition] = []

    # 1. XDFTABLE (2D Curves & 3D Maps)
    for tbl in root.findall("XDFTABLE"):
        title = (tbl.findtext("title") or "Unnamed Table").strip()
        desc = (tbl.findtext("description") or "").strip()
        cat_mem = tbl.find("CATEGORYMEM")
        cat_idx = cat_mem.attrib.get("category", "").lower() if cat_mem is not None else ""
        # CATEGORYMEM index is 1-based while CATEGORY index can be 0x0-based
        category = categories.get(cat_idx) or (
            categories.get(hex(max(0, _parse_int_auto(cat_idx) - 1))) if cat_idx.isdigit() else None
        ) or _infer_category_from_name(title)

        x_ax = AxisDefinition(name="X", length=1)
        y_ax = AxisDefinition(name="Y", length=1)
        z_addr = 0
        z_dtype = DataType.U16
        z_order = default_byte_order
        z_layout = MatrixLayout.ROW_MAJOR
        z_formula = FormulaSpec()
        z_unit = ""
        cols = 1
        rows = 1

        for ax_el in tbl.findall("XDFAXIS"):
            ax_id = ax_el.attrib.get("id", "").lower()
            count = int(ax_el.findtext("indexcount") or "1")
            units = (ax_el.findtext("units") or "").strip()
            math_el = ax_el.find("MATH")
            formula = _parse_xdf_math(math_el.attrib.get("equation", "X")) if math_el is not None else FormulaSpec()
            emb = ax_el.find("EMBEDDEDDATA")

            if ax_id == "z":
                z_addr, z_dtype, z_order, z_layout = _xdf_embedded_to_dtype(emb, default_byte_order)
                z_formula = formula
                z_unit = units
            elif ax_id in ("x", "y"):
                labels = [
                    float(lbl.attrib["value"])
                    for lbl in ax_el.findall("LABEL")
                    if "value" in lbl.attrib and _is_float(lbl.attrib["value"])
                ]
                if emb is not None and "mmedaddress" in emb.attrib:
                    a_addr, a_dtype, a_order, _ = _xdf_embedded_to_dtype(emb, default_byte_order)
                    adef = AxisDefinition(
                        name=units or ax_id.upper(),
                        unit=units,
                        length=max(1, count),
                        source=AxisSource.ADDRESS,
                        address=a_addr + base_offset,
                        data_type=a_dtype,
                        byte_order=a_order,
                        formula=formula,
                    )
                elif labels:
                    adef = AxisDefinition(
                        name=units or ax_id.upper(),
                        unit=units,
                        length=max(1, count),
                        source=AxisSource.FIXED,
                        fixed_values=labels,
                        formula=formula,
                    )
                else:
                    adef = AxisDefinition(
                        name=units or ax_id.upper(),
                        unit=units,
                        length=max(1, count),
                        source=AxisSource.INDEX,
                    )

                if ax_id == "x":
                    x_ax = adef
                    cols = max(1, count)
                else:
                    y_ax = adef
                    rows = max(1, count)

        dims = 3 if rows > 1 and cols > 1 else (2 if cols > 1 or rows > 1 else 1)
        if rows > 1 and cols == 1:
            # Normalize 1D vertical curve into horizontal curve
            cols, rows = rows, 1
            x_ax, y_ax = y_ax, AxisDefinition(name="Row", length=1)

        maps.append(
            MapDefinition(
                id=f"xdf_{uuid.uuid4().hex[:8]}",
                name=title,
                category=category,
                description=desc,
                unit=z_unit,
                dimensions=dims,  # type: ignore[arg-type]
                address=z_addr + base_offset,
                rows=rows,
                cols=cols,
                layout=z_layout,
                data_type=z_dtype,
                byte_order=z_order,
                formula=z_formula,
                x_axis=x_ax,
                y_axis=y_ax,
                source="xdf",
            )
        )

    # 2. XDFCONSTANT (Single Value Limiters, Switches, Scalars)
    for cst in root.findall("XDFCONSTANT"):
        title = (cst.findtext("title") or "Constant").strip()
        desc = (cst.findtext("description") or "").strip()
        units = (cst.findtext("units") or "").strip()
        emb = cst.find("EMBEDDEDDATA")
        c_addr, c_dtype, c_order, _ = _xdf_embedded_to_dtype(emb, default_byte_order)
        math_el = cst.find("MATH")
        c_formula = _parse_xdf_math(math_el.attrib.get("equation", "X")) if math_el is not None else FormulaSpec()
        maps.append(
            MapDefinition(
                id=f"xdf_cst_{uuid.uuid4().hex[:8]}",
                name=title,
                category=_infer_category_from_name(title),
                description=desc,
                unit=units,
                dimensions=1,
                address=c_addr + base_offset,
                rows=1,
                cols=1,
                data_type=c_dtype,
                byte_order=c_order,
                formula=c_formula,
                source="xdf",
            )
        )

    return maps


def export_xdf(maps: list[MapDefinition], project_name: str = "OpenOLS Export") -> bytes:
    """Export project maps into valid TunerPro .xdf XML format for cross-tool compatibility."""
    root = ET.Element("XDFFORMAT", version="1.70")
    hdr = ET.SubElement(root, "XDFHEADER")
    ET.SubElement(hdr, "deftitle").text = project_name
    ET.SubElement(hdr, "description").text = "Exported by OpenOLS Studio"

    cat_names = sorted({m.category for m in maps})
    cat_index_map = {name: idx for idx, name in enumerate(cat_names)}
    for name, idx in cat_index_map.items():
        ET.SubElement(hdr, "CATEGORY", index=f"0x{idx:X}", name=name)

    for m in maps:
        tbl = ET.SubElement(root, "XDFTABLE", uniqueid=f"0x{abs(hash(m.id)) & 0xFFFF:04X}", flags="0x30")
        ET.SubElement(tbl, "title").text = m.name
        if m.description:
            ET.SubElement(tbl, "description").text = m.description
        ET.SubElement(tbl, "CATEGORYMEM", index="0", category=str(cat_index_map[m.category] + 1))

        # X axis
        ax_x = ET.SubElement(tbl, "XDFAXIS", id="x", uniqueid="0x0")
        ET.SubElement(ax_x, "indexcount").text = str(m.cols)
        ET.SubElement(ax_x, "units").text = m.x_axis.unit
        _populate_xdf_axis(ax_x, m.x_axis)

        # Y axis
        ax_y = ET.SubElement(tbl, "XDFAXIS", id="y", uniqueid="0x0")
        ET.SubElement(ax_y, "indexcount").text = str(m.rows)
        ET.SubElement(ax_y, "units").text = m.y_axis.unit
        _populate_xdf_axis(ax_y, m.y_axis)

        # Z data
        ax_z = ET.SubElement(tbl, "XDFAXIS", id="z")
        ET.SubElement(ax_z, "units").text = m.unit
        ET.SubElement(ax_z, "decimalpl").text = str(m.formula.precision)
        _append_xdf_embedded(ax_z, m.address, m.data_type, m.byte_order, m.layout, m.rows, m.cols)
        eq = f"X*{m.formula.factor}+{m.formula.offset}" if m.formula.offset >= 0 else f"X*{m.formula.factor}{m.formula.offset}"
        math_el = ET.SubElement(ax_z, "MATH", equation=eq)
        ET.SubElement(math_el, "VAR", id="X")

    ET.indent(root, space="  ")
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


def _populate_xdf_axis(ax_el: ET.Element, adef: AxisDefinition) -> None:
    if adef.source == AxisSource.ADDRESS and adef.address is not None:
        _append_xdf_embedded(ax_el, adef.address, adef.data_type, adef.byte_order, MatrixLayout.ROW_MAJOR, 1, adef.length)
        eq = f"X*{adef.formula.factor}+{adef.formula.offset}" if adef.formula.offset >= 0 else f"X*{adef.formula.factor}{adef.formula.offset}"
        math_el = ET.SubElement(ax_el, "MATH", equation=eq)
        ET.SubElement(math_el, "VAR", id="X")
    elif adef.source == AxisSource.FIXED and adef.fixed_values:
        for idx, val in enumerate(adef.fixed_values[: adef.length]):
            ET.SubElement(ax_el, "LABEL", index=str(idx), value=f"{val:g}")


def _append_xdf_embedded(
    parent: ET.Element,
    addr: int,
    dtype: DataType,
    order: ByteOrder,
    layout: MatrixLayout,
    rows: int,
    cols: int,
) -> None:
    bits = _dtype_byte_size(dtype) * 8
    flags = 0
    if dtype in (DataType.I8, DataType.I16, DataType.I32):
        flags |= 0x01
    if order == ByteOrder.LOHI:
        flags |= 0x02
    if layout == MatrixLayout.COL_MAJOR:
        flags |= 0x04
    if dtype == DataType.F32:
        flags |= 0x10000
    ET.SubElement(
        parent,
        "EMBEDDEDDATA",
        mmedtypeflags=f"0x{flags:02X}",
        mmedaddress=f"0x{addr:X}",
        mmedelementsizebits=str(bits),
        mmedrowcount=str(rows),
        mmedcolcount=str(cols),
    )


def parse_mappack_json(text: str) -> list[MapDefinition]:
    payload = json.loads(text)
    items = payload["maps"] if isinstance(payload, dict) and "maps" in payload else payload
    return [MapDefinition(**item) for item in items]


def export_mappack_json(maps: list[MapDefinition], project_name: str = "OpenOLS MapPack") -> bytes:
    payload = {
        "format": "openols-mappack-v1",
        "project_name": project_name,
        "maps": [m.model_dump() for m in maps],
    }
    return json.dumps(payload, indent=2, ensure_ascii=False).encode("utf-8")


def export_mappack_kp(
    maps: list[MapDefinition],
    project_name: str = "OpenOLS MapPack",
    sw_number: str = "",
) -> bytes:
    """Export a compact OpenOLS/WinOLS-style .kp Map Pack archive."""
    payload = {
        "format": "openols-kp-v1",
        "project_name": project_name,
        "sw_number": sw_number,
        "maps": [m.model_dump() for m in maps],
    }
    raw_json = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    return b"OPENOLS_KP_V1\n" + gzip.compress(raw_json, compresslevel=6)


def parse_mappack_kp(
    raw_bytes: bytes, default_byte_order: ByteOrder = ByteOrder.LOHI
) -> list[MapDefinition]:
    """Import an OpenOLS .kp Map Pack (or plain JSON/gzipped JSON .kp)."""
    data = raw_bytes
    if data.startswith(b"OPENOLS_KP_V1\n"):
        data = gzip.decompress(data[len(b"OPENOLS_KP_V1\n") :])
    elif data.startswith(b"\x1f\x8b"):
        try:
            data = gzip.decompress(data)
        except OSError:
            pass

    text = _decode_definition_text(data)
    if text.lstrip().startswith(("{", "[")):
        return parse_mappack_json(text)

    # Best-effort fallback for text-embedded / CSV-like .kp exports
    if "," in text and any(h in text[:300].lower() for h in ("address", "адрес", "name", "имя")):
        return parse_mappack_csv(text, default_byte_order=default_byte_order)

    raise ValueError(
        "Этот бинарный файл WinOLS .kp использует закрытый проприетарный формат EVC. "
        "Экспортируйте его в WinOLS как .CSV / .A2L / .DAM или используйте OpenOLS .kp."
    )


def export_mappack_csv(
    maps: list[MapDefinition],
    columns: list[str] | None = None,
) -> bytes:
    """Export WinOLS-style CSV map list with selectable columns (Address, Name, Id, Size, Comment, ...)."""
    allowed = [
        "address",
        "name",
        "id",
        "size",
        "comment",
        "category",
        "unit",
        "data_type",
        "factor",
        "offset",
    ]
    selected = [c for c in (columns or ["address", "name", "id", "size", "comment"]) if c in allowed]
    if not selected:
        selected = ["address", "name", "id", "size", "comment"]

    buf = io.StringIO()
    writer = csv.writer(buf, delimiter=";")
    writer.writerow(selected)
    for m in maps:
        row_map = {
            "address": f"0x{m.address:06X}",
            "name": m.name,
            "id": m.signature_id or m.id,
            "size": f"{m.cols}x{m.rows}",
            "comment": m.comment or m.description,
            "category": m.category,
            "unit": m.unit,
            "data_type": m.data_type.value,
            "factor": str(m.formula.factor),
            "offset": str(m.formula.offset),
        }
        writer.writerow([row_map[col] for col in selected])
    return ("\ufeff" + buf.getvalue()).encode("utf-8")


def parse_mappack_csv(
    text: str, default_byte_order: ByteOrder = ByteOrder.LOHI
) -> list[MapDefinition]:
    """Import or update a map list from WinOLS/OpenOLS CSV (delimiter ';' or ',')."""
    sample = text[:2048]
    delim = ";" if sample.count(";") >= sample.count(",") else ","
    reader = csv.DictReader(io.StringIO(text.lstrip("\ufeff")), delimiter=delim)
    maps: list[MapDefinition] = []
    if not reader.fieldnames:
        return maps

    for row in reader:
        norm = {(k or "").strip().lower(): (v or "").strip() for k, v in row.items()}
        addr_raw = norm.get("address") or norm.get("адрес") or norm.get("start address") or ""
        addr_clean = addr_raw.replace("0x", "").replace("0X", "").replace("$", "").strip()
        if not addr_clean:
            continue
        try:
            addr = int(addr_clean, 16)
        except ValueError:
            continue

        name = norm.get("name") or norm.get("имя") or f"Map @ 0x{addr:05X}"
        sig_id = norm.get("id") or norm.get("idname") or ""
        comment = norm.get("comment") or norm.get("комментарий") or norm.get("description") or ""
        category = norm.get("category") or norm.get("folder") or norm.get("папка") or _infer_category_from_name(name)
        unit = norm.get("unit") or norm.get("ед.изм.") or ""

        cols, rows = 1, 1
        size_raw = norm.get("size") or norm.get("размер") or ""
        m_sz = re.search(r"(\d+)\s*[xX×*]\s*(\d+)", size_raw)
        if m_sz:
            cols = max(1, int(m_sz.group(1)))
            rows = max(1, int(m_sz.group(2)))

        dt_str = (norm.get("data_type") or "u16").lower()
        dtype = DataType(dt_str) if dt_str in {d.value for d in DataType} else DataType.U16
        factor = float(norm["factor"].replace(",", ".")) if norm.get("factor") and _is_float(norm["factor"].replace(",", ".")) else 1.0
        offset = float(norm["offset"].replace(",", ".")) if norm.get("offset") and _is_float(norm["offset"].replace(",", ".")) else 0.0
        dims: int = 1 if (rows == 1 and cols == 1) else (2 if (rows == 1 or cols == 1) else 3)

        maps.append(
            MapDefinition(
                id=f"csv_{uuid.uuid4().hex[:8]}",
                name=name,
                category=category,
                description=comment,
                comment=comment,
                signature_id=sig_id,
                unit=unit,
                dimensions=1 if dims == 1 else (2 if dims == 2 else 3),
                address=addr,
                rows=rows,
                cols=cols,
                data_type=dtype,
                byte_order=default_byte_order,
                formula=FormulaSpec(factor=factor, offset=offset, precision=2),
                x_axis=AxisDefinition(name="X", length=cols, source=AxisSource.INDEX),
                y_axis=AxisDefinition(name="Y", length=rows, source=AxisSource.INDEX),
                source="damos",
            )
        )
    return maps


# ============================================================================
# Helpers
# ============================================================================

def _dtype_byte_size(dtype: DataType) -> int:
    if dtype in (DataType.U8, DataType.I8):
        return 1
    if dtype in (DataType.U16, DataType.I16):
        return 2
    return 4


def _is_float(val: str) -> bool:
    try:
        float(val)
        return True
    except ValueError:
        return False


def _infer_category_from_name(name: str) -> str:
    u = name.upper()
    if any(k in u for k in ("TRQ", "TORQ", "MOMENT", "DW", "DRIVER", "PEDAL", "MRFA", "M_MAX")):
        return "Torque & Driver Wish"
    if any(k in u for k in ("BOOST", "TURBO", "LDR", "VNT", "N75", "WG", "MAP", "PLSOL", "PCR")):
        return "Turbo & Boost Control"
    if any(k in u for k in ("INJ", "SOI", "DURATION", "RAIL", "FUEL", "SMOKE", "LAMB", "AFR", "KRKTE", "TI_")):
        return "Fuel & Injection"
    if any(k in u for k in ("IGN", "SPARK", "ZW", "KFZW", "DWELL", "KNOCK")):
        return "Ignition & Knock"
    if any(k in u for k in ("EGR", "AGR", "DPF", "FAP", "CAT", "SCR", "ADBLUE", "SWIRL")):
        return "Exhaust & Emissions (EGR/DPF)"
    if any(k in u for k in ("DTC", "ERR", "FAULT", "DIAG", "DSM")):
        return "Diagnostics & DTC"
    if any(k in u for k in ("LIN", "SENSOR", "TEMP", "NTC", "MAF", "HFM")):
        return "Sensors & Linearization"
    if any(k in u for k in ("LIM", "SVBL", "SVRL", "VMAX", "NMAX", "RPM")):
        return "Limiters"
    return "Calibration Maps"


def parse_inca_dcm(
    text: str, default_byte_order: ByteOrder = ByteOrder.LOHI
) -> list[MapDefinition]:
    """
    OLS1012 Equivalent: Parse ETAS INCA .DCM (KONSERVIERUNG_FORMAT 2.0) calibration blocks
    (FESTWERT, KENNLINIE, KENNFELD) with optional @ADDRESS annotations and ST/X, ST/Y axes.
    """
    maps: list[MapDefinition] = []
    block_re = re.compile(
        r"\b(FESTWERT|KENNLINIE|KENNFELD|GRUPPENKENNLINIE|GRUPPENKENNFELD)\s+(\S+)(.*?)\bEND\b",
        re.DOTALL | re.IGNORECASE,
    )
    for m in block_re.finditer(text):
        kind = m.group(1).upper()
        ident = m.group(2).strip()
        rest = m.group(3)

        dims_tokens = re.findall(r"^\s*(\d+)(?:\s+(\d+))?", rest)
        cols = 1
        rows = 1
        dims: int = 1
        if "KENNLINIE" in kind:
            dims = 2
            cols = int(dims_tokens[0][0]) if dims_tokens and dims_tokens[0][0] else 8
        elif "KENNFELD" in kind:
            dims = 3
            if dims_tokens and dims_tokens[0][0]:
                cols = int(dims_tokens[0][0])
                rows = int(dims_tokens[0][1]) if dims_tokens[0][1] else 8
            else:
                cols, rows = 8, 8

        m_lang = re.search(r'LANGNAME\s+"([^"]*)"', rest, re.IGNORECASE)
        desc = m_lang.group(1).strip() if m_lang else ""
        m_unit = re.search(r'EINHEIT_W\s+"([^"]*)"', rest, re.IGNORECASE)
        unit = m_unit.group(1).strip() if m_unit else ""
        m_ux = re.search(r'EINHEIT_X\s+"([^"]*)"', rest, re.IGNORECASE)
        ux = m_ux.group(1).strip() if m_ux else ""
        m_uy = re.search(r'EINHEIT_Y\s+"([^"]*)"', rest, re.IGNORECASE)
        uy = m_uy.group(1).strip() if m_uy else ""

        m_addr = re.search(r"(?:ADRESSE|ADDRESS|@)\s*(?:0x|\$)?([0-9A-Fa-f]{4,8})", rest)
        addr = int(m_addr.group(1), 16) if m_addr else 0

        stx_vals: list[float] = []
        for sx_line in re.findall(r"ST/X\s+([^\r\n]+)", rest, re.IGNORECASE):
            stx_vals.extend(float(v) for v in sx_line.split() if _is_float(v))

        sty_vals: list[float] = []
        for sy_line in re.findall(r"ST/Y\s+([^\r\n]+)", rest, re.IGNORECASE):
            sty_vals.extend(float(v) for v in sy_line.split() if _is_float(v))

        display_name = f"{ident} — {desc}" if desc else ident
        maps.append(
            MapDefinition(
                id=f"dcm_{uuid.uuid4().hex[:8]}",
                name=display_name,
                category=_infer_category_from_name(display_name),
                description=desc,
                unit=unit,
                dimensions=1 if dims == 1 else (2 if dims == 2 else 3),
                address=addr,
                rows=max(1, rows),
                cols=max(1, cols),
                data_type=DataType.U16,
                byte_order=default_byte_order,
                formula=FormulaSpec(factor=1.0, offset=0.0, precision=2),
                x_axis=AxisDefinition(
                    name="X",
                    unit=ux,
                    length=max(1, cols),
                    source=AxisSource.FIXED if stx_vals else AxisSource.INDEX,
                    fixed_values=stx_vals[:cols],
                ),
                y_axis=AxisDefinition(
                    name="Y",
                    unit=uy,
                    length=max(1, rows),
                    source=AxisSource.FIXED if sty_vals else AxisSource.INDEX,
                    fixed_values=sty_vals[:rows],
                ),
                source="damos",
            )
        )
    return maps
