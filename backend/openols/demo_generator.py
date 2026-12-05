"""
Realistic Demo ECU Firmware & Definition Pack Generator (Bosch EDC15C2 2.0 HDi / C167 512 KB).

Generates:
1. 512 KB flash dump (`Citroen_Xantia_2.0HDi_EDC15C2_0281010590_353528.bin`) containing:
   - Authentic ASCII ECU identification strings (HW 0281010590, SW 1037353528, Part 9643627080)
   - Shared Axis Pool at start of calibration block (Engine Speed RPM & Injection Quantity mg/str)
   - Bosch 53324 MAP Sensor Linearization curve (4x1: mV -> mbar)
   - Torque Limiter (19x3), Smoke Limiter MAF (16x13), Coolant Temp Limiter (8x8), Driver's Wish (8x16)
   - Injector Duration (16x16), Target Boost (16x16), VNT N75 Duty (16x16), Atm Boost Limiter (8x10)
   - Headerless Start of Injection SOI (16x16) & Headerless Rail Pressure (16x16) using Shared Axes
   - EGR Target Air Mass (16x16) & Single-Value Boost/Rail Limiters (SVBL / SVRL)
   - Second Codeblock (+0x10000) with duplicate maps for Manual/Automatic softcoding sync
   - Valid Bosch C167 64KB sector Sum32+Complement checksums + Full-Image CRC32 trailer
2. Companion ASAM MCD-2 MC `.a2l` file (`EDC15C2_20HDi_Demo.a2l`)
3. Companion TunerPro `.xdf` file (`EDC15C2_20HDi_Demo.xdf`)
"""

from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path

import numpy as np

from .definitions import export_xdf
from .models import (
    AxisDefinition,
    AxisSource,
    ByteOrder,
    DataType,
    FormulaSpec,
    MapDefinition,
)


def _write_u16_le(buf: bytearray, addr: int, values: list[int]) -> int:
    raw = struct.pack(f"<{len(values)}H", *[max(0, min(65535, int(round(v)))) for v in values])
    buf[addr : addr + len(raw)] = raw
    return addr + len(raw)


def _write_bosch_curve(
    buf: bytearray,
    addr: int,
    desc_x: int,
    x_vals: list[int],
    z_vals: list[int],
) -> tuple[int, int, int]:
    """Write `[desc_x, len_x, x_vals..., z_vals...]` and return `(x_addr, z_addr, next_addr)`."""
    cur = _write_u16_le(buf, addr, [desc_x, len(x_vals)])
    x_addr = cur
    cur = _write_u16_le(buf, cur, x_vals)
    z_addr = cur
    cur = _write_u16_le(buf, cur, z_vals)
    return x_addr, z_addr, cur


def _write_bosch_3d_map(
    buf: bytearray,
    addr: int,
    desc_x: int,
    x_vals: list[int],
    desc_y: int,
    y_vals: list[int],
    z_matrix_2d: list[list[int]],
) -> tuple[int, int, int, int]:
    """
    Write `[desc_x, len_x, x_vals..., desc_y, len_y, y_vals..., z_flat...]`
    where `z_matrix_2d` has shape `(len(y_vals), len(x_vals))`.
    Returns `(x_addr, y_addr, z_addr, next_addr)`.
    """
    cur = _write_u16_le(buf, addr, [desc_x, len(x_vals)])
    x_addr = cur
    cur = _write_u16_le(buf, cur, x_vals)
    cur = _write_u16_le(buf, cur, [desc_y, len(y_vals)])
    y_addr = cur
    cur = _write_u16_le(buf, cur, y_vals)
    z_addr = cur
    flat = [val for row in z_matrix_2d for val in row]
    cur = _write_u16_le(buf, cur, flat)
    return x_addr, y_addr, z_addr, cur


def _populate_calibration_bank(buf: bytearray, bank_base: int, is_second_bank: bool = False) -> list[MapDefinition]:
    """Populate a realistic EDC15C2 2.0 HDi calibration sector at `bank_base`."""
    maps: list[MapDefinition] = []
    cur = bank_base + 0x0100

    rpm_16 = [750, 1000, 1250, 1500, 1750, 2000, 2250, 2500, 2750, 3000, 3250, 3500, 3750, 4000, 4250, 4500]
    iq_16 = [0, 250, 500, 750, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 5500, 6000, 7000]  # 0..70 mg

    # 1. Shared Axes Pool at beginning of calibration zone (for headerless SOI & Rail Pressure maps)
    cur = _write_u16_le(buf, cur, [50002, len(rpm_16)])
    shared_rpm_addr = cur
    cur = _write_u16_le(buf, cur, rpm_16)

    cur = _write_u16_le(buf, cur, [50100, len(iq_16)])
    shared_iq_addr = cur
    cur = _write_u16_le(buf, cur, iq_16)
    # Separator words so second shared axis isn't misread as a curve
    cur = _write_u16_le(buf, cur, [0xFFFF, 0xFFFF, 0xFFFF, 0xFFFF])

    # 2. Bosch 53324 MAP Sensor Linearization (4x1: mV -> mbar)
    map_mv = [400, 1800, 3200, 4650]
    map_mbar = [200, 980, 1740, 2500]
    x_a, z_a, cur = _write_bosch_curve(buf, cur, 53324, map_mv, map_mbar)
    maps.append(
        MapDefinition(
            id=f"edc15_map_lin_{z_a:05X}",
            name="MAP Sensor Linearization (53324)",
            category="Sensors & Linearization",
            description="Характеристика датчика абсолютного давления наддува (мВ -> мбар)",
            unit="mbar",
            dimensions=2,
            address=z_a,
            rows=1,
            cols=4,
            data_type=DataType.U16,
            byte_order=ByteOrder.LOHI,
            formula=FormulaSpec(factor=1.0, offset=0.0, precision=0),
            x_axis=AxisDefinition(
                name="Sensor Voltage",
                unit="mV",
                length=4,
                source=AxisSource.ADDRESS,
                address=x_a,
                descriptor_id=53324,
                formula=FormulaSpec(factor=1.0, offset=0.0, precision=0),
            ),
            source="a2l",
        )
    )
    cur += 16

    # 3. Torque Limiter (19x3: RPM vs Atm Pressure -> IQ mg/str)
    rpm_19 = [0, 750, 1000, 1250, 1500, 1750, 1900, 2000, 2250, 2500, 2750, 3000, 3250, 3500, 3750, 4000, 4250, 4500, 5000]
    atm_3 = [800, 900, 1000]
    base_tq = [0, 3100, 3450, 4100, 4850, 5500, 5850, 6000, 6000, 5950, 5850, 5700, 5500, 5250, 4950, 4600, 3800, 2400, 0]
    tq_mat = [
        [int(v * (0.86 + 0.07 * r)) - (40 if is_second_bank and v > 0 else 0) for v in base_tq]
        for r in range(3)
    ]
    x_a, y_a, z_a, cur = _write_bosch_3d_map(buf, cur, 50002, rpm_19, 50400, atm_3, tq_mat)
    maps.append(
        MapDefinition(
            id=f"edc15_tq_{z_a:05X}",
            name="Torque Limiter (Ограничитель момента)",
            category="Torque & Driver Wish",
            description="Максимальная цикловая подача топлива по оборотам и атмосферному давлению",
            unit="mg/str",
            dimensions=3,
            address=z_a,
            rows=3,
            cols=19,
            formula=FormulaSpec(factor=0.01, offset=0.0, precision=2),
            x_axis=AxisDefinition(name="Engine Speed", unit="RPM", length=19, source=AxisSource.ADDRESS, address=x_a, descriptor_id=50002, formula=FormulaSpec(factor=1.0, precision=0)),
            y_axis=AxisDefinition(name="Atm Pressure", unit="mbar", length=3, source=AxisSource.ADDRESS, address=y_a, descriptor_id=50400, formula=FormulaSpec(factor=1.0, precision=0)),
            source="a2l",
        )
    )
    cur += 16

    # 4. Smoke Limiter MAF (13x16: MAF vs RPM -> IQ mg/str)
    maf_13 = [3000, 3500, 4000, 4500, 5000, 5500, 6000, 6500, 7000, 7500, 8000, 9000, 10500]  # 300..1050 mg/str
    smoke_mat: list[list[int]] = []
    for r, rpm in enumerate(rpm_16):
        row = []
        afr = 16.8 if rpm < 2000 else (17.2 if rpm < 3500 else 17.8)
        for maf_raw in maf_13:
            maf_mg = maf_raw * 0.1
            iq_mg = min(68.0, max(12.0, maf_mg / afr))
            row.append(int(round(iq_mg * 100)))
        smoke_mat.append(row)
    x_a, y_a, z_a, cur = _write_bosch_3d_map(buf, cur, 50300, maf_13, 50002, rpm_16, smoke_mat)
    maps.append(
        MapDefinition(
            id=f"edc15_smoke_{z_a:05X}",
            name="Smoke Limiter MAF (Карта дымности)",
            category="Fuel & Injection",
            description="Ограничение подачи топлива по реальному расходу воздуха ДМРВ",
            unit="mg/str",
            dimensions=3,
            address=z_a,
            rows=16,
            cols=13,
            formula=FormulaSpec(factor=0.01, offset=0.0, precision=2),
            x_axis=AxisDefinition(name="Air Mass (MAF)", unit="mg/str", length=13, source=AxisSource.ADDRESS, address=x_a, descriptor_id=50300, formula=FormulaSpec(factor=0.1, precision=1)),
            y_axis=AxisDefinition(name="Engine Speed", unit="RPM", length=16, source=AxisSource.ADDRESS, address=y_a, descriptor_id=50002, formula=FormulaSpec(factor=1.0, precision=0)),
            source="a2l",
        )
    )
    cur += 16

    # 5. Coolant / Fuel Temperature IQ Limiter (8x8: Temp K vs RPM -> IQ mg/str)
    temp_8 = [2431, 2631, 2731, 2931, 3331, 3631, 3781, 3931]  # -30°C .. +120°C
    rpm_8 = [800, 1250, 1750, 2250, 2750, 3250, 3750, 4500]
    temp_mat: list[list[int]] = []
    for rpm in rpm_8:
        row = []
        for tk in temp_8:
            tc = tk * 0.1 - 273.15
            factor = 0.82 if tc < -10 else (1.0 if tc <= 98 else max(0.65, 1.0 - (tc - 98) * 0.014))
            rpm_cap = 6200 if rpm <= 3750 else 5100
            row.append(int(round(rpm_cap * factor)))
        temp_mat.append(row)
    x_a, y_a, z_a, cur = _write_bosch_3d_map(buf, cur, 50600, temp_8, 50002, rpm_8, temp_mat)
    maps.append(
        MapDefinition(
            id=f"edc15_tempiq_{z_a:05X}",
            name="Temperature IQ Protection Limiter",
            category="Limiters",
            description="Тепловая защита двигателя от перегрева и холодной нагрузки",
            unit="mg/str",
            dimensions=3,
            address=z_a,
            rows=8,
            cols=8,
            formula=FormulaSpec(factor=0.01, offset=0.0, precision=2),
            x_axis=AxisDefinition(name="Coolant Temp", unit="°C", length=8, source=AxisSource.ADDRESS, address=x_a, descriptor_id=50600, formula=FormulaSpec(factor=0.1, offset=-273.15, precision=1)),
            y_axis=AxisDefinition(name="Engine Speed", unit="RPM", length=8, source=AxisSource.ADDRESS, address=y_a, descriptor_id=50002, formula=FormulaSpec(factor=1.0, precision=0)),
            source="a2l",
        )
    )
    cur += 16

    # 6. Driver's Wish (8x16: Pedal % vs RPM -> IQ mg/str)
    pedal_8 = [0, 1000, 2000, 3500, 5000, 7000, 8500, 10000]  # 0..100%
    dw_mat: list[list[int]] = []
    for rpm in rpm_16:
        rpm_scale = 1.0 if rpm <= 3800 else max(0.55, 1.0 - (rpm - 3800) / 2200.0)
        row = [int(round((p / 10000.0) ** 1.15 * 6600 * rpm_scale)) for p in pedal_8]
        dw_mat.append(row)
    x_a, y_a, z_a, cur = _write_bosch_3d_map(buf, cur, 50200, pedal_8, 50002, rpm_16, dw_mat)
    maps.append(
        MapDefinition(
            id=f"edc15_dw_{z_a:05X}",
            name="Driver's Wish (Педаль газа)",
            category="Torque & Driver Wish",
            description="Запрос цикловой подачи топлива от положения педали акселератора",
            unit="mg/str",
            dimensions=3,
            address=z_a,
            rows=16,
            cols=8,
            formula=FormulaSpec(factor=0.01, offset=0.0, precision=2),
            x_axis=AxisDefinition(name="Pedal Position", unit="%", length=8, source=AxisSource.ADDRESS, address=x_a, descriptor_id=50200, formula=FormulaSpec(factor=0.01, precision=1)),
            y_axis=AxisDefinition(name="Engine Speed", unit="RPM", length=16, source=AxisSource.ADDRESS, address=y_a, descriptor_id=50002, formula=FormulaSpec(factor=1.0, precision=0)),
            source="a2l",
        )
    )
    cur += 16

    # 7. Injector Duration (16x16: IQ vs Rail Pressure -> us)
    rail_16 = [2500, 3000, 3500, 4500, 5500, 6500, 7500, 8500, 9500, 10500, 11500, 12000, 12500, 13000, 13500, 14000]
    dur_mat: list[list[int]] = []
    for rp_raw in rail_16:
        rp_bar = rp_raw * 0.1
        row = []
        for iq_raw in iq_16:
            iq_mg = iq_raw * 0.01
            us = int(round(145.0 + (iq_mg * 460.0) / math.sqrt(max(200.0, rp_bar))))
            row.append(us)
        dur_mat.append(row)
    x_a, y_a, z_a, cur = _write_bosch_3d_map(buf, cur, 50100, iq_16, 50500, rail_16, dur_mat)
    maps.append(
        MapDefinition(
            id=f"edc15_dur_{z_a:05X}",
            name="Injector Opening Duration (Время впрыска)",
            category="Fuel & Injection",
            description="Длительность импульса открытия форсунок Common Rail в микросекундах",
            unit="us",
            dimensions=3,
            address=z_a,
            rows=16,
            cols=16,
            formula=FormulaSpec(factor=1.0, offset=0.0, precision=0),
            x_axis=AxisDefinition(name="Injection Quantity", unit="mg/str", length=16, source=AxisSource.ADDRESS, address=x_a, descriptor_id=50100, formula=FormulaSpec(factor=0.01, precision=2)),
            y_axis=AxisDefinition(name="Rail Pressure", unit="bar", length=16, source=AxisSource.ADDRESS, address=y_a, descriptor_id=50500, formula=FormulaSpec(factor=0.1, precision=1)),
            source="a2l",
        )
    )
    cur += 16

    # 8. Target Boost Pressure (16x16: IQ vs RPM -> mbar)
    boost_mat: list[list[int]] = []
    for rpm in rpm_16:
        rpm_bell = math.exp(-((rpm - 2650.0) / 1750.0) ** 2)
        row = []
        for iq_raw in iq_16:
            load = iq_raw / 7000.0
            mbar = int(round(990 + load * (920 + 280 * rpm_bell)))
            row.append(min(2250, mbar))
        boost_mat.append(row)
    x_a, y_a, z_a, cur = _write_bosch_3d_map(buf, cur, 50100, iq_16, 50002, rpm_16, boost_mat)
    maps.append(
        MapDefinition(
            id=f"edc15_boost_{z_a:05X}",
            name="Target Boost Pressure (Желаемый наддув)",
            category="Turbo & Boost Control",
            description="Целевое абсолютное давление наддува турбокомпрессора",
            unit="mbar",
            dimensions=3,
            address=z_a,
            rows=16,
            cols=16,
            formula=FormulaSpec(factor=1.0, offset=0.0, precision=0),
            x_axis=AxisDefinition(name="Injection Quantity", unit="mg/str", length=16, source=AxisSource.ADDRESS, address=x_a, descriptor_id=50100, formula=FormulaSpec(factor=0.01, precision=2)),
            y_axis=AxisDefinition(name="Engine Speed", unit="RPM", length=16, source=AxisSource.ADDRESS, address=y_a, descriptor_id=50002, formula=FormulaSpec(factor=1.0, precision=0)),
            source="a2l",
        )
    )
    cur += 16

    # 9. N75 Boost Solenoid Duty Cycle (16x16: IQ vs RPM -> %)
    n75_mat: list[list[int]] = []
    for rpm in rpm_16:
        row = []
        for iq_raw in iq_16:
            duty = 76.0 - (rpm - 750) * 0.0085 - (iq_raw / 7000.0) * 18.5
            row.append(int(round(max(24.0, min(80.0, duty)) * 100)))
        n75_mat.append(row)
    x_a, y_a, z_a, cur = _write_bosch_3d_map(buf, cur, 50100, iq_16, 50002, rpm_16, n75_mat)
    maps.append(
        MapDefinition(
            id=f"edc15_n75_{z_a:05X}",
            name="N75 Boost Valve Duty (Клапан наддува)",
            category="Turbo & Boost Control",
            description="Базовая скважность клапана управления геометрией/вестгейтом турбины",
            unit="%",
            dimensions=3,
            address=z_a,
            rows=16,
            cols=16,
            formula=FormulaSpec(factor=0.01, offset=0.0, precision=1),
            x_axis=AxisDefinition(name="Injection Quantity", unit="mg/str", length=16, source=AxisSource.ADDRESS, address=x_a, descriptor_id=50100, formula=FormulaSpec(factor=0.01, precision=2)),
            y_axis=AxisDefinition(name="Engine Speed", unit="RPM", length=16, source=AxisSource.ADDRESS, address=y_a, descriptor_id=50002, formula=FormulaSpec(factor=1.0, precision=0)),
            source="a2l",
        )
    )
    cur += 16

    # 10. Atmospheric Boost Limiter (6x10: Atm Pressure vs RPM -> mbar)
    atm_6 = [750, 820, 880, 940, 980, 1020]
    rpm_10 = [1000, 1500, 1750, 2000, 2500, 3000, 3500, 4000, 4250, 4500]
    atm_boost_mat = [
        [int(round(min(2280, 1450 + (atm - 750) * 2.1 + min(320, (rpm - 1000) * 0.18)))) for atm in atm_6]
        for rpm in rpm_10
    ]
    x_a, y_a, z_a, cur = _write_bosch_3d_map(buf, cur, 50400, atm_6, 50002, rpm_10, atm_boost_mat)
    maps.append(
        MapDefinition(
            id=f"edc15_atmboost_{z_a:05X}",
            name="Atmospheric Boost Limiter (Лимитер наддува по атмосфере)",
            category="Turbo & Boost Control",
            description="Защита турбокомпрессора от перекрута в высокогорье",
            unit="mbar",
            dimensions=3,
            address=z_a,
            rows=10,
            cols=6,
            formula=FormulaSpec(factor=1.0, offset=0.0, precision=0),
            x_axis=AxisDefinition(name="Atm Pressure", unit="mbar", length=6, source=AxisSource.ADDRESS, address=x_a, descriptor_id=50400, formula=FormulaSpec(factor=1.0, precision=0)),
            y_axis=AxisDefinition(name="Engine Speed", unit="RPM", length=10, source=AxisSource.ADDRESS, address=y_a, descriptor_id=50002, formula=FormulaSpec(factor=1.0, precision=0)),
            source="a2l",
        )
    )
    cur += 16

    # 11. EGR Target Air Mass (16x16: IQ vs RPM -> mg/str)
    egr_mat: list[list[int]] = []
    for rpm in rpm_16:
        row = []
        for iq_raw in iq_16:
            if rpm > 2900 or iq_raw > 3600:
                maf_target = 9500  # EGR closed -> 950 mg/str fresh air
            else:
                maf_target = int(round(2900 + (rpm / 3000.0) * 2600 + (iq_raw / 3600.0) * 3200))
            row.append(maf_target)
        egr_mat.append(row)
    x_a, y_a, z_a, cur = _write_bosch_3d_map(buf, cur, 50100, iq_16, 50002, rpm_16, egr_mat)
    maps.append(
        MapDefinition(
            id=f"edc15_egr_{z_a:05X}",
            name="EGR Desired Air Mass (Карта EGR)",
            category="Exhaust & Emissions (EGR/DPF)",
            description="Целевой расход свежего воздуха для регулирования клапана рециркуляции ОГ",
            unit="mg/str",
            dimensions=3,
            address=z_a,
            rows=16,
            cols=16,
            formula=FormulaSpec(factor=0.1, offset=0.0, precision=1),
            x_axis=AxisDefinition(name="Injection Quantity", unit="mg/str", length=16, source=AxisSource.ADDRESS, address=x_a, descriptor_id=50100, formula=FormulaSpec(factor=0.01, precision=2)),
            y_axis=AxisDefinition(name="Engine Speed", unit="RPM", length=16, source=AxisSource.ADDRESS, address=y_a, descriptor_id=50002, formula=FormulaSpec(factor=1.0, precision=0)),
            source="a2l",
        )
    )

    # Pad with 0xFFFF before headerless maps (exactly as in real EDC15C2 dumps!)
    cur = ((cur + 31) // 32) * 32
    buf[cur : cur + 16] = b"\xff" * 16
    cur += 16

    # 12. HEADERLESS Start of Injection SOI (16x16 -> °KW BTDC, factor 0.0234375, Shared Axes!)
    soi_addr = cur
    soi_mat: list[list[int]] = []
    for rpm in rpm_16:
        row = []
        for iq_raw in iq_16:
            deg = 1.5 + ((rpm - 750) / 3750.0) * 14.5 + (iq_raw / 7000.0) * 7.8
            raw_kw = int(round(deg / 0.0234375))
            row.append(raw_kw)
        soi_mat.append(row)
    cur = _write_u16_le(buf, soi_addr, [v for r in soi_mat for v in r])
    maps.append(
        MapDefinition(
            id=f"edc15_soi_{soi_addr:05X}",
            name="Start of Injection SOI (Угол начала впрыска — общие оси)",
            category="Fuel & Injection",
            description="Безосевая 3D-карта УОНВ, использующая общие оси оборотов и подачи из начала блока калибровок",
            unit="°KW BTDC",
            dimensions=3,
            address=soi_addr,
            rows=16,
            cols=16,
            formula=FormulaSpec(factor=0.0234375, offset=0.0, precision=2),
            x_axis=AxisDefinition(name="Injection Quantity (Shared)", unit="mg/str", length=16, source=AxisSource.ADDRESS, address=shared_iq_addr, formula=FormulaSpec(factor=0.01, precision=2)),
            y_axis=AxisDefinition(name="Engine Speed (Shared)", unit="RPM", length=16, source=AxisSource.ADDRESS, address=shared_rpm_addr, formula=FormulaSpec(factor=1.0, precision=0)),
            source="a2l",
        )
    )

    buf[cur : cur + 16] = b"\xff" * 16
    cur += 16

    # 13. HEADERLESS Rail Pressure Map (16x16 -> bar, factor 0.1, Shared Axes!)
    rail_map_addr = cur
    rail_mat: list[list[int]] = []
    for rpm in rpm_16:
        row = []
        for iq_raw in iq_16:
            bar = 280.0 + ((rpm - 750) / 3750.0) * 520.0 + (iq_raw / 7000.0) * 550.0
            row.append(int(round(min(1350.0, bar) * 10.0)))
        rail_mat.append(row)
    cur = _write_u16_le(buf, rail_map_addr, [v for r in rail_mat for v in r])
    maps.append(
        MapDefinition(
            id=f"edc15_rail_{rail_map_addr:05X}",
            name="Rail Pressure Target (Давление топлива в рампе — общие оси)",
            category="Fuel & Injection",
            description="Безосевая 3D-карта целевого давления Common Rail (общие оси RPM и IQ)",
            unit="bar",
            dimensions=3,
            address=rail_map_addr,
            rows=16,
            cols=16,
            formula=FormulaSpec(factor=0.1, offset=0.0, precision=1),
            x_axis=AxisDefinition(name="Injection Quantity (Shared)", unit="mg/str", length=16, source=AxisSource.ADDRESS, address=shared_iq_addr, formula=FormulaSpec(factor=0.01, precision=2)),
            y_axis=AxisDefinition(name="Engine Speed (Shared)", unit="RPM", length=16, source=AxisSource.ADDRESS, address=shared_rpm_addr, formula=FormulaSpec(factor=1.0, precision=0)),
            source="a2l",
        )
    )

    buf[cur : cur + 16] = b"\xff" * 16
    cur += 16

    # 14. Single-Value Boost Limiter (SVBL = 2350 mbar) & Rail Limiter (SVRL = 1450.0 bar)
    svbl_addr = cur
    cur = _write_u16_le(buf, svbl_addr, [2350])
    svrl_addr = cur
    cur = _write_u16_le(buf, svrl_addr, [14500])

    maps.append(
        MapDefinition(
            id=f"edc15_svbl_{svbl_addr:05X}",
            name="SVBL — Single Value Boost Limiter",
            category="Limiters",
            description="Абсолютный одиночный ограничитель максимального давления наддува",
            unit="mbar",
            dimensions=1,
            address=svbl_addr,
            rows=1,
            cols=1,
            formula=FormulaSpec(factor=1.0, offset=0.0, precision=0),
            source="a2l",
        )
    )
    maps.append(
        MapDefinition(
            id=f"edc15_svrl_{svrl_addr:05X}",
            name="SVRL — Single Value Rail Pressure Limiter",
            category="Limiters",
            description="Абсолютный аварийный порог давления топлива в рампе Common Rail",
            unit="bar",
            dimensions=1,
            address=svrl_addr,
            rows=1,
            cols=1,
            formula=FormulaSpec(factor=0.1, offset=0.0, precision=1),
            source="a2l",
        )
    )

    return maps


def export_demo_a2l(maps: list[MapDefinition], project_name: str = "Bosch_EDC15C2_20HDi") -> bytes:
    """Generate a standards-compliant ASAM MCD-2 MC (.a2l) definition file for all given maps."""
    lines: list[str] = [
        'ASAP2_VERSION 1 61',
        '/begin PROJECT OpenOLS_Demo "Bosch EDC15C2 2.0 HDi Calibration Definitions"',
        f'  /begin MODULE {project_name} "ECU Flash Image"',
        "",
        "    /begin RECORD_LAYOUT RL_UWORD_VAL",
        "      FNC_VALUES 1 UWORD ROW_DIR DIRECT",
        "    /end RECORD_LAYOUT",
        "",
        "    /begin RECORD_LAYOUT RL_UWORD_MAP",
        "      FNC_VALUES 1 UWORD ROW_DIR DIRECT",
        "    /end RECORD_LAYOUT",
        "",
    ]

    # Emit COMPU_METHOD blocks
    for m in maps:
        cm_id = f"CM_{m.id.upper()}"
        inv_b = 1.0 / m.formula.factor if abs(m.formula.factor) > 1e-12 else 1.0
        inv_c = -m.formula.offset / m.formula.factor if abs(m.formula.factor) > 1e-12 else 0.0
        lines.extend(
            [
                f'    /begin COMPU_METHOD {cm_id} "{m.name} scaling"',
                f'      RAT_FUNC "%.{m.formula.precision}f" "{m.unit}"',
                f"      COEFFS 0 {inv_b:.8f} {inv_c:.8f} 0 0 1",
                "    /end COMPU_METHOD",
                "",
            ]
        )
        if m.dimensions >= 2 and m.x_axis.source == AxisSource.ADDRESS and m.x_axis.address is not None:
            x_cm = f"CM_X_{m.id.upper()}"
            xb = 1.0 / m.x_axis.formula.factor if abs(m.x_axis.formula.factor) > 1e-12 else 1.0
            xc = -m.x_axis.formula.offset / m.x_axis.formula.factor if abs(m.x_axis.formula.factor) > 1e-12 else 0.0
            lines.extend(
                [
                    f'    /begin COMPU_METHOD {x_cm} "{m.x_axis.name}"',
                    f'      RAT_FUNC "%.{m.x_axis.formula.precision}f" "{m.x_axis.unit}"',
                    f"      COEFFS 0 {xb:.8f} {xc:.8f} 0 0 1",
                    "    /end COMPU_METHOD",
                    f'    /begin AXIS_PTS AX_X_{m.id.upper()} "{m.x_axis.name}"',
                    f"      0x{m.x_axis.address:06X} NO_INPUT_QUANTITY RL_UWORD_VAL 0 {x_cm} {m.x_axis.length} -10000 100000",
                    "    /end AXIS_PTS",
                    "",
                ]
            )
        if m.dimensions == 3 and m.y_axis.source == AxisSource.ADDRESS and m.y_axis.address is not None:
            y_cm = f"CM_Y_{m.id.upper()}"
            yb = 1.0 / m.y_axis.formula.factor if abs(m.y_axis.formula.factor) > 1e-12 else 1.0
            yc = -m.y_axis.formula.offset / m.y_axis.formula.factor if abs(m.y_axis.formula.factor) > 1e-12 else 0.0
            lines.extend(
                [
                    f'    /begin COMPU_METHOD {y_cm} "{m.y_axis.name}"',
                    f'      RAT_FUNC "%.{m.y_axis.formula.precision}f" "{m.y_axis.unit}"',
                    f"      COEFFS 0 {yb:.8f} {yc:.8f} 0 0 1",
                    "    /end COMPU_METHOD",
                    f'    /begin AXIS_PTS AX_Y_{m.id.upper()} "{m.y_axis.name}"',
                    f"      0x{m.y_axis.address:06X} NO_INPUT_QUANTITY RL_UWORD_VAL 0 {y_cm} {m.y_axis.length} -10000 100000",
                    "    /end AXIS_PTS",
                    "",
                ]
            )

        char_type = "VALUE" if m.dimensions == 1 else ("CURVE" if m.dimensions == 2 else "MAP")
        lines.extend(
            [
                f'    /begin CHARACTERISTIC {m.id.upper()} "{m.name} — {m.description}"',
                f"      {char_type} 0x{m.address:06X} RL_UWORD_MAP 0 {cm_id} -100000 100000",
            ]
        )
        if m.dimensions >= 2:
            lines.extend(
                [
                    "      /begin AXIS_DESCR",
                    f"        COM_AXIS NO_INPUT_QUANTITY CM_X_{m.id.upper()} {m.cols} -10000 100000",
                    f"        AXIS_PTS_REF AX_X_{m.id.upper()}",
                    "      /end AXIS_DESCR",
                ]
            )
        if m.dimensions == 3:
            lines.extend(
                [
                    "      /begin AXIS_DESCR",
                    f"        COM_AXIS NO_INPUT_QUANTITY CM_Y_{m.id.upper()} {m.rows} -10000 100000",
                    f"        AXIS_PTS_REF AX_Y_{m.id.upper()}",
                    "      /end AXIS_DESCR",
                ]
            )
        lines.extend(["    /end CHARACTERISTIC", ""])

    lines.extend(["  /end MODULE", "/end PROJECT", ""])
    return "\n".join(lines).encode("utf-8")


def build_demo_edc15_bundle(samples_dir: Path | None = None) -> tuple[bytes, list[MapDefinition], bytes, bytes]:
    """
    Build a 512 KB Bosch EDC15C2 2.0 HDi firmware binary + primary MapDefinitions (with linked Codeblock 2 duplicates)
    + sample `.a2l` and `.xdf` files.
    """
    size = 512 * 1024  # 0x80000 bytes (AM29F400BT 512 KB Flash)
    rng = np.random.default_rng(20261203)
    buf = bytearray(b"\xff" * size)

    # Realistic C167 MCU pseudo-code in program flash (0x00000 .. 0x5BFFF) so Hex & 2D views look authentic
    code_words = rng.integers(0x1000, 0xE800, size=0x2C000, dtype=np.uint16)
    buf[0x00000:0x58000] = code_words.astype("<u2").tobytes()

    # Authentic Bosch / PSA / VAG ECU Identification block at 0x5FD00
    id_strings = (
        b"BOSCH EDC15C2-11.1 PSA 2.0 HDi 8V/16V CR\x00"
        b"0281010590\x00"
        b"1037353528\x00"
        b"9643627080\x00"
        b"03G906016GN\x00"
        b"CITROEN XANTIA ACTIVA 2.0 HDi DW10ATED\x00"
    )
    buf[0x5FD00 : 0x5FD00 + len(id_strings)] = id_strings

    # Populate Codeblock 1 (Manual Gearbox @ 0x60000) & Codeblock 2 (Automatic Gearbox @ 0x70000)
    bank1_maps = _populate_calibration_bank(buf, 0x60000, is_second_bank=False)
    bank2_maps = _populate_calibration_bank(buf, 0x70000, is_second_bank=True)

    for m1, m2 in zip(bank1_maps, bank2_maps):
        m1.duplicate_addresses = [m2.address]

    # Populate realistic Bosch OBD-II P-code table (32 codes @ 0x58000) + parallel DTC Switch/Class Mask (@ 0x58060)
    demo_dtcs_u16 = [
        0x0100, 0x0101, 0x0102, 0x0103, 0x0105, 0x0106, 0x0107, 0x0108,
        0x0110, 0x0115, 0x0120, 0x0190, 0x0191, 0x0192, 0x0193, 0x0201,
        0x0202, 0x0203, 0x0204, 0x0234, 0x0299, 0x0335, 0x0340, 0x0400,
        0x0401, 0x0402, 0x0403, 0x0404, 0x0489, 0x0500, 0x1351, 0xC100,
    ]
    for idx_dtc, code_w in enumerate(demo_dtcs_u16):
        buf[0x58000 + idx_dtc * 2 : 0x58000 + idx_dtc * 2 + 2] = code_w.to_bytes(2, "little")
        buf[0x58060 + idx_dtc] = 0x02 if code_w in {0x0234, 0x0190, 0x0335} else 0x01

    # Populate 8192-scaled (0..8192 = 0..100.00%) % Duty map @ 0x5A000 (for blind %-Map Hunter without Damos)
    pct_grid = np.zeros((12, 12), dtype=np.uint16)
    for r in range(12):
        for c in range(12):
            val = int(round(min(8192.0, (r / 9.0) * 4200.0 + (c / 8.0) * 5100.0)))
            pct_grid[r, c] = val
    buf[0x5A000 : 0x5A000 + 12 * 12 * 2] = pct_grid.astype("<u2").tobytes()

    # Write genuine Bosch C167 64KB Sector Sum32 + Inverse Complement pairs at end of sectors 0..6,
    # and full-image IEEE CRC32 at end of sector 7 (`0x7FFFC`)!
    for sec in range(7):
        s_start = sec * 0x10000
        cs_pos = s_start + 0x10000 - 8
        words = np.frombuffer(buf[s_start:cs_pos], dtype="<u2")
        s32 = int(np.sum(words, dtype=np.uint64)) & 0xFFFFFFFF
        inv = (~s32) & 0xFFFFFFFF
        buf[cs_pos : cs_pos + 4] = s32.to_bytes(4, "little")
        buf[cs_pos + 4 : cs_pos + 8] = inv.to_bytes(4, "little")

    full_crc_pos = size - 4
    full_crc = zlib.crc32(buf[:full_crc_pos]) & 0xFFFFFFFF
    buf[full_crc_pos:size] = full_crc.to_bytes(4, "little")

    fw_bytes = bytes(buf)
    a2l_bytes = export_demo_a2l(bank1_maps)
    xdf_bytes = export_xdf(bank1_maps, project_name="Citroen Xantia 2.0 HDi EDC15C2")

    if samples_dir is not None:
        samples_dir.mkdir(parents=True, exist_ok=True)
        (samples_dir / "Citroen_Xantia_2.0HDi_EDC15C2_0281010590_353528.bin").write_bytes(fw_bytes)
        (samples_dir / "EDC15C2_20HDi_Demo.a2l").write_bytes(a2l_bytes)
        (samples_dir / "EDC15C2_20HDi_Demo.xdf").write_bytes(xdf_bytes)

    return fw_bytes, bank1_maps, a2l_bytes, xdf_bytes
