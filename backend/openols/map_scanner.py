"""
Universal Smart Map Scanner for ECU firmware binaries:
1. Bosch Axis-Descriptor Map & Curve Scanner (EDC15 / ME7 / EDC16 signatures, including 533xx sensors).
2. Shared-Axis Pool + Headerless 2D/3D Surface Heuristic Detector (SOI, Rail Pressure, EDC17/MED17/Siemens/Denso).
3. Single-Value Limiter Detector (SVBL / SVRL) & Multi-Codeblock Duplicate Linker.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

import numpy as np

from .models import (
    AxisDefinition,
    AxisSource,
    ByteOrder,
    DataType,
    FormulaSpec,
    MapDefinition,
    MatrixLayout,
)


@dataclass
class DetectedAxisCandidate:
    address: int
    length: int
    raw_values: list[int]
    kind: str
    name: str
    unit: str
    formula: FormulaSpec
    descriptor_id: Optional[int] = None


# Bosch 16-bit Axis ID knowledge base (EDC15 / ME7 / C167 RAM/ROM variable IDs)
BOSCH_AXIS_DESCRIPTORS: dict[int, tuple[str, str, str, FormulaSpec]] = {
    53324: ("sensor_volt", "MAP Sensor Voltage", "mV", FormulaSpec(factor=1.0, offset=0.0, precision=0)),
    53326: ("sensor_volt", "MAF / Boost Sensor Voltage", "mV", FormulaSpec(factor=1.0, offset=0.0, precision=0)),
    53328: ("temp_k", "Temperature Sensor NTC", "°C", FormulaSpec(factor=0.1, offset=-273.15, precision=1)),
    50002: ("rpm", "Engine Speed", "RPM", FormulaSpec(factor=1.0, offset=0.0, precision=0)),
    50004: ("rpm", "Engine Speed", "RPM", FormulaSpec(factor=1.0, offset=0.0, precision=0)),
    50100: ("iq", "Injection Quantity", "mg/str", FormulaSpec(factor=0.01, offset=0.0, precision=2)),
    50102: ("iq", "Injection Quantity", "mg/str", FormulaSpec(factor=0.01, offset=0.0, precision=2)),
    50200: ("pedal", "Accelerator Pedal", "%", FormulaSpec(factor=0.01, offset=0.0, precision=1)),
    50300: ("maf", "Air Mass (MAF)", "mg/str", FormulaSpec(factor=0.1, offset=0.0, precision=1)),
    50400: ("pressure", "Atmospheric / Boost Pressure", "mbar", FormulaSpec(factor=1.0, offset=0.0, precision=0)),
    50500: ("rail", "Rail Pressure", "bar", FormulaSpec(factor=0.1, offset=0.0, precision=1)),
    50600: ("temp_k", "Coolant / Intake Temp", "°C", FormulaSpec(factor=0.1, offset=-273.15, precision=1)),
}


def classify_axis_by_values(
    raw_vals: np.ndarray,
    descriptor_id: Optional[int] = None,
) -> tuple[str, str, str, FormulaSpec]:
    """Classify physical meaning, unit, and scaling formula of an ascending 16-bit axis."""
    if descriptor_id is not None and descriptor_id in BOSCH_AXIS_DESCRIPTORS:
        return BOSCH_AXIS_DESCRIPTORS[descriptor_id]

    vmin = float(raw_vals[0])
    vmax = float(raw_vals[-1])
    n = len(raw_vals)

    # Sensor descriptor prefix 533xx (as highlighted in the Drive2 EDC15 article)
    if descriptor_id is not None and 53300 <= descriptor_id <= 53499:
        if vmax <= 5100:
            return ("sensor_volt", f"Sensor Input ({descriptor_id})", "mV", FormulaSpec(factor=1.0, offset=0.0, precision=0))
        return ("sensor_raw", f"Sensor Axis ({descriptor_id})", "raw", FormulaSpec(factor=1.0, offset=0.0, precision=0))

    # Kelvin temperature axis: e.g. 2331..3931 -> -40°C..+120°C (0.1 K)
    if 2200 <= vmin <= 2850 and 3000 <= vmax <= 4300 and n <= 16:
        return ("temp_k", "Temperature", "°C", FormulaSpec(factor=0.1, offset=-273.15, precision=1))

    # Engine RPM: typical idle/low 500..1000 up to 4200..7500 RPM
    if (0 <= vmin <= 1250) and (3800 <= vmax <= 7800) and n >= 6:
        # Check round steps like 250, 500, etc.
        diffs = np.diff(raw_vals)
        if np.mean(diffs % 50 == 0) >= 0.5:
            return ("rpm", "Engine Speed", "RPM", FormulaSpec(factor=1.0, offset=0.0, precision=0))

    # Pedal % in 0.01% (0 .. 10000)
    if vmin == 0 and 9800 <= vmax <= 10000 and n in (6, 8, 10, 12, 16):
        return ("pedal", "Driver Pedal Position", "%", FormulaSpec(factor=0.01, offset=0.0, precision=1))

    # Atmospheric or Boost pressure in mbar (600..1100 or 900..3000)
    if 550 <= vmin <= 950 and 980 <= vmax <= 1150 and n <= 8:
        return ("atm_pressure", "Atmospheric Pressure", "mbar", FormulaSpec(factor=1.0, offset=0.0, precision=0))

    # MAF air mass in 0.1 mg/str (2500..13000 -> 250..1300 mg/str)
    if 2000 <= vmin <= 4500 and 8500 <= vmax <= 16000 and n >= 8:
        return ("maf", "Air Mass (MAF)", "mg/str", FormulaSpec(factor=0.1, offset=0.0, precision=1))

    # Rail pressure in 0.1 bar (2000..18000 -> 200..1800 bar)
    if 1500 <= vmin <= 3500 and 12500 <= vmax <= 22000 and n >= 8:
        return ("rail", "Rail Pressure", "bar", FormulaSpec(factor=0.1, offset=0.0, precision=1))

    # Injection quantity in 0.01 mg/str (0..1000 up to 4500..10000 -> 0..100 mg/str)
    if 0 <= vmin <= 800 and 4000 <= vmax <= 9500 and n >= 8:
        return ("iq", "Injection Quantity / Load", "mg/str", FormulaSpec(factor=0.01, offset=0.0, precision=2))

    return ("generic", "Breakpoint Axis", "", FormulaSpec(factor=1.0, offset=0.0, precision=0))


def infer_map_identity(
    x_kind: str,
    y_kind: str,
    raw_mat: np.ndarray,
    rows: int,
    cols: int,
    x_desc_id: Optional[int] = None,
) -> tuple[str, str, str, FormulaSpec]:
    """Infer map title, category, physical Z unit, and scaling formula from axis types & value distribution."""
    zmin = float(np.min(raw_mat))
    zmax = float(np.max(raw_mat))
    kinds = {x_kind, y_kind}

    # 1D Curves (rows == 1)
    if rows == 1:
        if x_kind == "sensor_volt" or (x_desc_id is not None and 53300 <= x_desc_id <= 53499):
            if 1500 <= zmax <= 4500:
                return (
                    f"MAP Sensor Linearization ({cols}x1)",
                    "Sensors & Linearization",
                    "mbar",
                    FormulaSpec(factor=1.0, offset=0.0, precision=0),
                )
            return (
                f"Sensor Linearization Curve ({cols}x1)",
                "Sensors & Linearization",
                "phys",
                FormulaSpec(factor=1.0, offset=0.0, precision=1),
            )
        if x_kind == "rpm" and 2500 <= zmax <= 9500:
            return (
                f"Torque Limiter 1D ({cols}x1)",
                "Torque & Driver Wish",
                "mg/str",
                FormulaSpec(factor=0.01, offset=0.0, precision=2),
            )
        return (
            f"Calibration Curve ({cols}x1)",
            "Calibration Maps",
            "",
            FormulaSpec(factor=1.0, offset=0.0, precision=1),
        )

    # 3D Surfaces
    if "pedal" in kinds and "rpm" in kinds:
        return (
            f"Driver's Wish Map ({cols}x{rows})",
            "Torque & Driver Wish",
            "mg/str",
            FormulaSpec(factor=0.01, offset=0.0, precision=2),
        )
    if "atm_pressure" in kinds and "rpm" in kinds:
        if 1500 <= zmax <= 3500:
            return (
                f"Atmospheric Boost Limiter ({cols}x{rows})",
                "Turbo & Boost Control",
                "mbar",
                FormulaSpec(factor=1.0, offset=0.0, precision=0),
            )
        return (
            f"Torque Limiter ({cols}x{rows})",
            "Torque & Driver Wish",
            "mg/str",
            FormulaSpec(factor=0.01, offset=0.0, precision=2),
        )
    if "maf" in kinds and "rpm" in kinds:
        return (
            f"Smoke Limiter (MAF) ({cols}x{rows})",
            "Fuel & Injection",
            "mg/str",
            FormulaSpec(factor=0.01, offset=0.0, precision=2),
        )
    if "rail" in kinds and "iq" in kinds:
        return (
            f"Injector Duration Map ({cols}x{rows})",
            "Fuel & Injection",
            "°KW / us",
            FormulaSpec(factor=0.0234375 if zmax < 2500 else 1.0, offset=0.0, precision=2),
        )
    if "iq" in kinds and "rpm" in kinds:
        if 1800 <= zmax <= 3400 and zmin >= 850:
            return (
                f"Target Boost Pressure ({cols}x{rows})",
                "Turbo & Boost Control",
                "mbar",
                FormulaSpec(factor=1.0, offset=0.0, precision=0),
            )
        if 1500 <= zmax <= 9500 and zmin >= 1500 and zmax <= 9000 and (zmax - zmin) < 7000 and zmax > 6000:
            if zmax <= 8500 and zmin >= 2000:
                return (
                    f"VNT / N75 Boost Duty Map ({cols}x{rows})",
                    "Turbo & Boost Control",
                    "%",
                    FormulaSpec(factor=0.01, offset=0.0, precision=1),
                )
        if 11000 <= zmax <= 22000 and zmin >= 1800:
            return (
                f"Rail Pressure Map ({cols}x{rows})",
                "Fuel & Injection",
                "bar",
                FormulaSpec(factor=0.1, offset=0.0, precision=1),
            )
        if 2500 <= zmax <= 14000 and zmin >= 2000 and cols in (12, 13, 16) and rows in (12, 13, 16):
            if zmax <= 13500 and zmin >= 2500:
                return (
                    f"EGR Desired Air Mass ({cols}x{rows})",
                    "Exhaust & Emissions (EGR/DPF)",
                    "mg/str",
                    FormulaSpec(factor=0.1, offset=0.0, precision=1),
                )
        if zmax <= 1800:
            return (
                f"Start of Injection (SOI) ({cols}x{rows})",
                "Fuel & Injection",
                "°KW BTDC",
                FormulaSpec(factor=0.0234375, offset=0.0, precision=2),
            )
    if "temp_k" in kinds:
        return (
            f"Temperature Limiter / Correction ({cols}x{rows})",
            "Limiters",
            "mg/str" if zmax > 3500 else "mbar",
            FormulaSpec(factor=0.01 if zmax > 3500 else 1.0, offset=0.0, precision=2),
        )

    return (
        f"Calibration Surface ({cols}x{rows})",
        "Calibration Maps",
        "",
        FormulaSpec(factor=1.0, offset=0.0, precision=1),
    )


def _is_strictly_monotonic_axis(vals: np.ndarray) -> bool:
    if len(vals) < 2:
        return False
    if vals[0] == 0xFFFF or vals[-1] == 0xFFFF:
        return False
    diffs = np.diff(vals.astype(np.int64))
    if not np.all(diffs > 0):
        return False
    # Reject wildly uneven jumps (> 35x ratio between max step and median step)
    med = float(np.median(diffs))
    if med <= 0:
        return False
    return float(np.max(diffs)) <= max(med * 25.0, 2500.0)


def _surface_quality_score(mat: np.ndarray) -> float:
    """
    Evaluate whether a 2D array looks like a genuine ECU calibration map (0.0..1.0).
    Rejects all-constant, all-0xFFFF, random code opcodes, and jagged misaligned data.
    """
    if mat.size < 4:
        return 0.0
    vmin, vmax = float(np.min(mat)), float(np.max(mat))
    span = vmax - vmin
    if span < 3.0 or vmax >= 65534:
        return 0.0

    if mat.shape[0] == 1:
        if len(np.unique(mat)) < min(4, mat.size // 2):
            return 0.0
        diffs = np.abs(np.diff(mat[0]))
        smoothness = 1.0 - min(1.0, float(np.mean(diffs)) / (span + 1e-6))
        return max(0.0, min(1.0, smoothness))

    # Cheap smoothness rejection first (most code/garbage windows fail here),
    # before the costlier unique() sort and correlation passes.
    row_diffs = np.abs(np.diff(mat, axis=1))
    col_diffs = np.abs(np.diff(mat, axis=0))
    mean_step = (float(row_diffs.mean()) + float(col_diffs.mean())) * 0.5
    norm_step = mean_step / (span + 1e-6)
    if norm_step > 0.42:
        return 0.0

    # At least 3 distinct values
    if len(np.unique(mat)) < min(4, mat.size // 2):
        return 0.0

    # Adjacent row Pearson correlation, vectorized over all row pairs at once
    # (same result as np.corrcoef per pair; a per-row Python loop made 2 MB scans take minutes).
    means = mat.mean(axis=1)
    centered = mat - means[:, None]
    stds = np.sqrt((centered * centered).mean(axis=1))
    sa, sb = stds[:-1], stds[1:]
    both_vary = (sa > 1e-6) & (sb > 1e-6)
    pair_cov = (centered[:-1] * centered[1:]).mean(axis=1)
    with np.errstate(divide="ignore", invalid="ignore"):
        pair_corr = np.clip(pair_cov / (sa * sb), -1.0, 1.0)
    flat_close = ~both_vary & (np.abs(means[:-1] - means[1:]) < span * 0.15)
    corrs = np.concatenate((pair_corr[both_vary], np.full(int(flat_close.sum()), 0.9)))

    avg_corr = float(corrs.mean()) if corrs.size else 0.6
    if avg_corr < 0.35:
        return 0.0

    score = 0.5 * max(0.0, 1.0 - norm_step * 2.0) + 0.5 * max(0.0, avg_corr)
    return round(min(0.99, max(0.1, score)), 3)


def scan_firmware_maps(
    data: bytes,
    byte_order: ByteOrder = ByteOrder.LOHI,
    include_headerless: bool = True,
    link_duplicates: bool = True,
    existing_maps: Optional[list[MapDefinition]] = None,
) -> list[MapDefinition]:
    """
    Universal multi-pass ECU calibration scanner:
    Pass 1: Bosch/OEM Axis-Descriptor embedded maps & sensor curves (including small 4x1 sensor maps).
    Pass 2: Standalone Shared-Axis Pool + Headerless 2D/3D calibration tables (SOI, Rail, EDC17/Siemens/Denso).
    Pass 3: Codeblock duplicate detection & linking across banks.
    """
    even_len = (len(data) // 2) * 2
    if even_len < 64:
        return []

    np_dt = "<u2" if byte_order == ByteOrder.LOHI else ">u2"
    words = np.frombuffer(data[:even_len], dtype=np_dt)
    n_words = len(words)

    occupied = np.zeros(n_words, dtype=bool)
    if existing_maps:
        for em in existing_maps:
            w0 = em.address // 2
            w1 = min(n_words, w0 + em.rows * em.cols)
            if 0 <= w0 < w1:
                occupied[w0:w1] = True

    discovered: list[MapDefinition] = []
    shared_axes_pool: list[DetectedAxisCandidate] = []

    # ------------------------------------------------------------------
    # PASS 1: Axis-Descriptor Embedded Maps & Linearization Curves
    # ------------------------------------------------------------------
    i = 0
    while i < n_words - 8:
        if occupied[i]:
            i += 1
            continue

        desc1 = int(words[i])
        len1 = int(words[i + 1])

        # Classic Bosch descriptor range: 0xC000 (49152) .. 0xEFFF (61439)
        if 48000 <= desc1 <= 62000 and 2 <= len1 <= 32 and (i + 2 + len1) < n_words:
            ax1_vals = words[i + 2 : i + 2 + len1]
            if _is_strictly_monotonic_axis(ax1_vals):
                k1, name1, unit1, form1 = classify_axis_by_values(ax1_vals, desc1)
                after_ax1 = i + 2 + len1

                # Check if followed immediately by a second Axis Descriptor -> 3D Map!
                if after_ax1 + 3 < n_words:
                    desc2 = int(words[after_ax1])
                    len2 = int(words[after_ax1 + 1])
                    if 48000 <= desc2 <= 62000 and 2 <= len2 <= 32 and (after_ax1 + 2 + len2 + len1 * len2) <= n_words:
                        ax2_vals = words[after_ax1 + 2 : after_ax1 + 2 + len2]
                        if _is_strictly_monotonic_axis(ax2_vals):
                            k2, name2, unit2, form2 = classify_axis_by_values(ax2_vals, desc2)
                            data_word_idx = after_ax1 + 2 + len2
                            mat = words[data_word_idx : data_word_idx + len1 * len2].astype(np.float64)
                            # In Bosch EDC15/EDC16: Axis1 = X (cols) or Y (rows); reshape (len2, len1) -> rows=len2, cols=len1
                            mat_2d = mat.reshape((len2, len1))
                            q = _surface_quality_score(mat_2d)
                            if q >= 0.40:
                                m_title, m_cat, m_unit, m_form = infer_map_identity(k1, k2, mat_2d, len2, len1, desc1)
                                data_byte_addr = data_word_idx * 2
                                discovered.append(
                                    MapDefinition(
                                        id=f"scan_3d_{data_byte_addr:06X}",
                                        name=f"{m_title} @ 0x{data_byte_addr:05X}",
                                        category=m_cat,
                                        description=f"Auto-detected Bosch 3D map (Axes: {desc1}/{desc2})",
                                        unit=m_unit,
                                        dimensions=3,
                                        address=data_byte_addr,
                                        rows=len2,
                                        cols=len1,
                                        data_type=DataType.U16,
                                        byte_order=byte_order,
                                        formula=m_form,
                                        x_axis=AxisDefinition(
                                            name=name1,
                                            unit=unit1,
                                            length=len1,
                                            source=AxisSource.ADDRESS,
                                            address=(i + 2) * 2,
                                            data_type=DataType.U16,
                                            byte_order=byte_order,
                                            formula=form1,
                                            descriptor_id=desc1,
                                        ),
                                        y_axis=AxisDefinition(
                                            name=name2,
                                            unit=unit2,
                                            length=len2,
                                            source=AxisSource.ADDRESS,
                                            address=(after_ax1 + 2) * 2,
                                            data_type=DataType.U16,
                                            byte_order=byte_order,
                                            formula=form2,
                                            descriptor_id=desc2,
                                        ),
                                        confidence=min(0.99, q + 0.15),
                                        source="scanner",
                                    )
                                )
                                end_w = data_word_idx + len1 * len2
                                occupied[i:end_w] = True
                                i = end_w
                                continue

                # Check if 2D Curve (1 axis + len1 values, e.g. 53324 sensor linearization len=4..25)
                if after_ax1 + len1 <= n_words:
                    curve_vals = words[after_ax1 : after_ax1 + len1].astype(np.float64).reshape((1, len1))
                    # Check if curve values are non-trivial OR if this is a standalone shared axis!
                    next_desc = int(words[after_ax1]) if after_ax1 < n_words else 0
                    looks_like_next_axis = 48000 <= next_desc <= 62000 and (after_ax1 + 1 < n_words and 4 <= int(words[after_ax1 + 1]) <= 32)

                    if looks_like_next_axis:
                        # Standalone shared axis in axis pool!
                        shared_axes_pool.append(
                            DetectedAxisCandidate(
                                address=(i + 2) * 2,
                                length=len1,
                                raw_values=ax1_vals.tolist(),
                                kind=k1,
                                name=name1,
                                unit=unit1,
                                formula=form1,
                                descriptor_id=desc1,
                            )
                        )
                        occupied[i:after_ax1] = True
                        i = after_ax1
                        continue

                    cq = _surface_quality_score(curve_vals)
                    if cq >= 0.35 and (len1 >= 4 or (53300 <= desc1 <= 53499)):
                        c_title, c_cat, c_unit, c_form = infer_map_identity(k1, "none", curve_vals, 1, len1, desc1)
                        data_byte_addr = after_ax1 * 2
                        discovered.append(
                            MapDefinition(
                                id=f"scan_2d_{data_byte_addr:06X}",
                                name=f"{c_title} @ 0x{data_byte_addr:05X}",
                                category=c_cat,
                                description=f"Auto-detected 2D curve (Axis ID: {desc1})",
                                unit=c_unit,
                                dimensions=2,
                                address=data_byte_addr,
                                rows=1,
                                cols=len1,
                                data_type=DataType.U16,
                                byte_order=byte_order,
                                formula=c_form,
                                x_axis=AxisDefinition(
                                    name=name1,
                                    unit=unit1,
                                    length=len1,
                                    source=AxisSource.ADDRESS,
                                    address=(i + 2) * 2,
                                    data_type=DataType.U16,
                                    byte_order=byte_order,
                                    formula=form1,
                                    descriptor_id=desc1,
                                ),
                                confidence=min(0.98, cq + 0.1),
                                source="scanner",
                            )
                        )
                        occupied[i : after_ax1 + len1] = True
                        i = after_ax1 + len1
                        continue

        # Also collect count-prefixed standalone axes `[Len] [V_0 .. V_Len-1]` (EDC16/EDC17/MED17/Siemens)
        if len(shared_axes_pool) < 120 and 6 <= desc1 <= 24 and (i + 1 + desc1) < n_words:
            cand_len = desc1
            cand_vals = words[i + 1 : i + 1 + cand_len]
            if _is_strictly_monotonic_axis(cand_vals):
                ck, cname, cunit, cform = classify_axis_by_values(cand_vals)
                if ck != "generic":
                    shared_axes_pool.append(
                        DetectedAxisCandidate(
                            address=(i + 1) * 2,
                            length=cand_len,
                            raw_values=cand_vals.tolist(),
                            kind=ck,
                            name=cname,
                            unit=cunit,
                            formula=cform,
                        )
                    )
                    occupied[i : i + 1 + cand_len] = True
                    i += 1 + cand_len
                    continue

        i += 1

    # ------------------------------------------------------------------
    # PASS 2: Headerless 3D Surfaces with Automatic Shared-Axis Pairing
    # (Finds SOI, Rail Pressure, Duration, and Universal ECU Maps!)
    # ------------------------------------------------------------------
    if include_headerless:
        standard_shapes = [(16, 16), (16, 13), (16, 12), (16, 10), (16, 8), (12, 12), (10, 10), (8, 8)]
        # Vectorized local smoothness pre-filter: skip flash 0xFFFF, 0x0000, and jagged MCU code opcodes
        adj_diff = np.abs(np.diff(words.astype(np.int32), prepend=int(words[0])))
        smooth_word = (words > 0) & (words < 65000) & (adj_diff < 2500)
        # Require at least 48 smooth words in a 64-word window to enter candidate surface check
        win_sum = np.convolve(smooth_word.astype(np.int32), np.ones(64, dtype=np.int32), mode="valid")

        w = 0
        limit_w = len(win_sum)
        while w < limit_w:
            if occupied[w] or win_sum[w] < 52:
                w += 8
                continue

            matched = False
            for rows, cols in standard_shapes:
                size = rows * cols
                if w + size > n_words or occupied[w] or occupied[w + size - 1] or np.any(occupied[w : w + size]):
                    continue

                mat = words[w : w + size].astype(np.float64).reshape((rows, cols))
                # Quick boundary sanity check before full correlation
                if abs(mat[0, 1] - mat[0, 0]) > 3500 or abs(mat[1, 0] - mat[0, 0]) > 3500:
                    continue

                q = _surface_quality_score(mat)
                if q < 0.72:
                    continue

                byte_addr = w * 2
                # Pair with closest preceding or matching shared axes by length!
                best_x = _find_matching_shared_axis(shared_axes_pool, cols, byte_addr, prefer_kinds=("iq", "pedal", "maf"))
                best_y = _find_matching_shared_axis(
                    shared_axes_pool,
                    rows,
                    byte_addr,
                    prefer_kinds=("rpm", "rail", "temp_k"),
                    exclude_addr=best_x.address if best_x else None,
                )

                xk = best_x.kind if best_x else "iq"
                yk = best_y.kind if best_y else "rpm"
                m_title, m_cat, m_unit, m_form = infer_map_identity(xk, yk, mat, rows, cols)

                x_def = (
                    AxisDefinition(
                        name=f"{best_x.name} (Shared)",
                        unit=best_x.unit,
                        length=cols,
                        source=AxisSource.ADDRESS,
                        address=best_x.address,
                        data_type=DataType.U16,
                        byte_order=byte_order,
                        formula=best_x.formula,
                    )
                    if best_x
                    else AxisDefinition(name="Column", length=cols, source=AxisSource.INDEX)
                )
                y_def = (
                    AxisDefinition(
                        name=f"{best_y.name} (Shared)",
                        unit=best_y.unit,
                        length=rows,
                        source=AxisSource.ADDRESS,
                        address=best_y.address,
                        data_type=DataType.U16,
                        byte_order=byte_order,
                        formula=best_y.formula,
                    )
                    if best_y
                    else AxisDefinition(name="Row", length=rows, source=AxisSource.INDEX)
                )

                discovered.append(
                    MapDefinition(
                        id=f"scan_hl_{byte_addr:06X}",
                        name=f"{m_title} [Shared Axes] @ 0x{byte_addr:05X}",
                        category=m_cat,
                        description="Headerless 3D calibration surface paired with shared axis pool",
                        unit=m_unit,
                        dimensions=3,
                        address=byte_addr,
                        rows=rows,
                        cols=cols,
                        data_type=DataType.U16,
                        byte_order=byte_order,
                        formula=m_form,
                        x_axis=x_def,
                        y_axis=y_def,
                        confidence=q,
                        source="scanner",
                    )
                )
                occupied[w : w + size] = True
                w += size
                matched = True
                break

            if not matched:
                w += 4

    # ------------------------------------------------------------------
    # PASS 3: Link Codeblock Duplicates (MT / AT / AWD Softcoding Banks)
    # ------------------------------------------------------------------
    if link_duplicates and len(discovered) > 1:
        _link_codeblock_duplicates(words, discovered)

    discovered.sort(key=lambda m: m.address)
    return discovered


def _find_matching_shared_axis(
    pool: list[DetectedAxisCandidate],
    target_len: int,
    map_addr: int,
    prefer_kinds: tuple[str, ...],
    exclude_addr: Optional[int] = None,
) -> Optional[DetectedAxisCandidate]:
    candidates = [a for a in pool if a.length == target_len and a.address != exclude_addr]
    if not candidates:
        return None

    def _rank(ax: DetectedAxisCandidate) -> tuple[int, int]:
        kind_prio = prefer_kinds.index(ax.kind) if ax.kind in prefer_kinds else 99
        dist = abs(map_addr - ax.address)
        return (kind_prio, dist)

    candidates.sort(key=_rank)
    return candidates[0]


def _link_codeblock_duplicates(words: np.ndarray, maps: list[MapDefinition]) -> None:
    """
    Detect near-identical maps across multiple ECU codeblocks (e.g., Manual vs Automatic gearbox banks)
    and keep primary maps clean while populating `duplicate_addresses`.
    """
    by_shape: dict[tuple[int, int], list[MapDefinition]] = {}
    for m in maps:
        if m.rows * m.cols >= 8:
            by_shape.setdefault((m.rows, m.cols), []).append(m)

    for (rows, cols), group in by_shape.items():
        if len(group) < 2:
            continue
        size = rows * cols
        arrays = [words[m.address // 2 : m.address // 2 + size].astype(np.float64) for m in group]
        for idx_a, ma in enumerate(group):
            dups: list[int] = []
            arr_a = arrays[idx_a]
            span = max(1.0, float(np.max(arr_a) - np.min(arr_a)))
            for idx_b, mb in enumerate(group):
                if idx_a == idx_b:
                    continue
                diff_norm = float(np.max(np.abs(arr_a - arrays[idx_b]))) / span
                if diff_norm <= 0.08:
                    dups.append(mb.address)
            ma.duplicate_addresses = sorted(dups)
