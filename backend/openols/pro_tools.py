"""Advanced WinOLS Pro tools: DTC Table Auto-Scanner & 1-Click DTC Off, Parallel Maps Finder,
Blind Percentage (% / 8192 / 10000) Map Hunter, Cross-Revision Damos Auto-Offset,
OBD NOREAD File Protection, and OEM Funktionsrahmen Glossary."""

from __future__ import annotations

import uuid
from typing import Literal, Optional

import numpy as np
from pydantic import BaseModel, Field

from .binary_io import DTYPE_SPECS, read_map_matrices, read_values_1d
from .models import AxisDefinition, AxisSource, ByteOrder, DataType, FormulaSpec, MapDefinition

# Common SAE J2012 / Bosch / VAG / Denso DTC descriptions in Russian
DTC_DESCRIPTIONS: dict[str, str] = {
    "P0100": "ДМРВ (MAF) — неисправность электрической цепи расходомера воздуха",
    "P0101": "ДМРВ (MAF) — выход сигнала из допустимого диапазона",
    "P0102": "ДМРВ (MAF) — низкий уровень сигнала",
    "P0103": "ДМРВ (MAF) — высокий уровень сигнала",
    "P0105": "Датчик абсолютного давления (MAP) — неисправность цепи",
    "P0106": "Датчик давления наддува (MAP) — недостоверный сигнал",
    "P0107": "Датчик давления наддува (MAP) — низкий уровень сигнала",
    "P0108": "Датчик давления наддува (MAP) — высокий уровень сигнала",
    "P0110": "Датчик температуры впускного воздуха (IAT) — неисправность цепи",
    "P0115": "Датчик температуры охлаждающей жидкости (ECT) — неисправность цепи",
    "P0120": "Датчик положения педали / дроссельной заслонки A — сбой цепи",
    "P0190": "Датчик давления топлива в рампе (Rail Pressure) — сбой цепи",
    "P0191": "Датчик давления в рампе — выход сигнала из диапазона регулирования",
    "P0192": "Датчик давления топлива в рампе — низкое напряжение",
    "P0193": "Датчик давления топлива в рампе — высокое напряжение",
    "P0201": "Форсунка цилиндра 1 — обрыв или КЗ цепи управления",
    "P0202": "Форсунка цилиндра 2 — обрыв или КЗ цепи управления",
    "P0203": "Форсунка цилиндра 3 — обрыв или КЗ цепи управления",
    "P0204": "Форсунка цилиндра 4 — обрыв или КЗ цепи управления",
    "P0234": "Передув турбокомпрессора (Boost Pressure Exceeded Limit)",
    "P0299": "Недодув турбокомпрессора (Boost Pressure Low)",
    "P0335": "Датчик положения коленвала (CKP) — отсутствие или сбой сигнала",
    "P0340": "Датчик положения распредвала (CMP) — неисправность цепи",
    "P0400": "Система рециркуляции ОГ (EGR) — неисправность потока",
    "P0401": "Система рециркуляции ОГ (EGR) — недостаточный проток газов",
    "P0402": "Система рециркуляции ОГ (EGR) — избыточный проток газов",
    "P0403": "Клапан EGR — неисправность цепи управления соленоидом",
    "P0404": "Клапан EGR — выход положения за пределы регулирования",
    "P0420": "Низкая эффективность каталитического нейтрализатора (Bank 1)",
    "P0489": "Управление клапаном EGR — низкое напряжение / КЗ на массу",
    "P0490": "Управление клапаном EGR — высокое напряжение",
    "P0500": "Датчик скорости автомобиля (VSS) — отсутствие сигнала",
    "P0544": "Датчик температуры ОГ (EGT Sensor 1) — неисправность цепи",
    "P0606": "Внутренняя ошибка контроллера ЭБУ / контроль крутящего момента",
    "P1351": "Реле свечей накаливания — обрыв цепи свечей при диагностике",
    "P2002": "Сажевый фильтр (DPF) — эффективность ниже порога (Bank 1)",
    "P2015": "Вихревые заслонки впускного коллектора (Swirl Flaps) — ошибка датчика",
    "P242F": "Сажевый фильтр (DPF) — критическое заполнение золой / блокировка",
    "P2452": "Датчик дифференциального давления DPF — неисправность цепи",
    "U0100": "Потеря связи по шине CAN с блоком управления двигателем / КПП",
}


class DtcEntry(BaseModel):
    index: int
    code: str
    raw_word: int
    description: str
    code_address: int
    mask_address: Optional[int] = None
    mask_value: int = 1
    ori_mask_value: int = 1
    enabled: bool = True


class DtcTableScanResult(BaseModel):
    detected: bool
    codes_table_address: int = 0
    mask_table_address: Optional[int] = None
    mask_width_bytes: int = 1
    total_codes: int = 0
    disabled_count: int = 0
    entries: list[DtcEntry] = Field(default_factory=list)


class ParallelMapCandidate(BaseModel):
    address: int
    similarity: float
    min_phys: float
    max_phys: float
    mean_phys: float
    already_linked: bool = False


class PercentMapCandidate(BaseModel):
    address: int
    rows: int
    cols: int
    raw_ceiling: int
    factor: float
    plateau_ratio: float
    min_pct: float
    max_pct: float
    suggested_name: str


class FileProtectionStatus(BaseModel):
    noread_active: bool
    noread_address: Optional[int] = None
    watermark_text: str = ""
    watermark_address: Optional[int] = None


class FunktionsrahmenItem(BaseModel):
    code: str
    ecu_platform: str
    title_ru: str
    unit: str
    typical_factor: str
    safety_note: str


FUNKTIONSRAHMEN_DB: list[FunktionsrahmenItem] = [
    FunktionsrahmenItem(
        code="KFMIRL / KFMIOP",
        ecu_platform="Bosch ME7 / MED9 / MED17 / MG1",
        title_ru="Запрос наполнения от момента и обратная модель оптимального момента",
        unit="% / Н·м",
        typical_factor="0.023438 (16-bit)",
        safety_note="Обе карты являются взаимно обратными: при подъёме KFMIRL согласуйте ось KFMIOP, иначе сработает мониторинг момента (P0606).",
    ),
    FunktionsrahmenItem(
        code="LDRXN / KFLDHBN",
        ecu_platform="Bosch ME7 / MED9 / MED17",
        title_ru="Максимальное расчётное наполнение (наддув) и ограничение по степени сжатия компрессора",
        unit="% rl / Ratio",
        typical_factor="0.023438 / 0.015625",
        safety_note="Контролируйте запас по детонации и температуре выхлопных газов (EGT).",
    ),
    FunktionsrahmenItem(
        code="LAMFA / KFLBTS",
        ecu_platform="Bosch MED17 / Simos 18.1 EA888",
        title_ru="Запрос состава смеси водителем и карта обогащения для защиты турбины от перегрева (Component Protection)",
        unit="Lambda (λ)",
        typical_factor="0.000244 (1/4096)",
        safety_note="Как показано в разборе Simos 18.1 EA888: нельзя обеднять смесь в зоне высоких оборотов — защита турбины удерживает EGT ниже 950–980 °C.",
    ),
    FunktionsrahmenItem(
        code="put_sp_t / T_CAT_PROT",
        ecu_platform="Continental Simos 18.1 / 18.10 (VAG EA888 Gen3)",
        title_ru="Модель температуры крыльчатки турбокомпрессора и порог термозащиты по откату УОЗ/наддува",
        unit="°C / hPa",
        typical_factor="0.1 °C / 1.0 hPa",
        safety_note="При Stage 1/2 не поднимайте порог EGT выше физического предела горячей части IHI IS20/IS38.",
    ),
    FunktionsrahmenItem(
        code="MRFA / Driver Wish (_map)",
        ecu_platform="Bosch EDC15 / EDC16 / EDC17",
        title_ru="Запрос цикловой подачи / крутящего момента от педали акселератора",
        unit="mg/str или Н·м",
        typical_factor="0.01 mg или 0.1 Н·м",
        safety_note="Сохраняйте плавность в диапазоне 0–30% педали для комфортного дозирования тяги.",
    ),
    FunktionsrahmenItem(
        code="MBEG / Torque Limiter (_map)",
        ecu_platform="Bosch EDC15 / EDC16 / EDC17 / MD1",
        title_ru="Главный ограничитель крутящего момента по оборотам и атмосферному давлению",
        unit="mg/str или Н·м",
        typical_factor="0.01 mg или 0.1 Н·м",
        safety_note="Не завышайте момент ниже 1500–1700 об/мин во избежание пробоя двухмассового маховика.",
    ),
    FunktionsrahmenItem(
        code="Rauchbegrenzung / Smoke MAF-MAP",
        ecu_platform="Bosch EDC15 / EDC16 / EDC17",
        title_ru="Ограничитель топлива по воздуху / наддуву (карта дымности AFR)",
        unit="mg/str",
        typical_factor="0.01 mg/str",
        safety_note="Для бездымного Stage 1 выдерживайте соотношение воздух/топливо AFR не богаче 16.5–17.2:1.",
    ),
    FunktionsrahmenItem(
        code="SVBL (plsol_max_C)",
        ecu_platform="Bosch EDC15 / EDC16 / EDC17",
        title_ru="Одиночный абсолютный ограничитель давления наддува (константа _C)",
        unit="mbar (hPa)",
        typical_factor="1.0 mbar",
        safety_note="Должен быть выше пика Target Boost на 50–100 мбар, но ниже предела датчика MAP (53324).",
    ),
    FunktionsrahmenItem(
        code="SOI / Spritzbeginn",
        ecu_platform="Bosch EDC15 / EDC16 / EDC17 / Denso",
        title_ru="Угол опережения начала впрыска (часто серия параллельных карт по температуре ОЖ)",
        unit="°ПКВ до ВМТ",
        typical_factor="0.023438 (360/15360) или 0.01",
        safety_note="Используйте функцию «Параллельные карты» для синхронной правки активных температурных карт SOI.",
    ),
    FunktionsrahmenItem(
        code="Denso Vertical Fuel / Boost",
        ecu_platform="Denso SH7058 / SH7059 / Gen2 (Toyota, Mazda, Mitsubishi, Nissan)",
        title_ru="Калибровочные матрицы вертикальной организации (Column-Major) с 16-bit / Float32 осями",
        unit="mm³/str / kPa",
        typical_factor="HiLo (Big-Endian) или Float32",
        safety_note="Переключите обход матрицы в режим «Vertical (Denso)» и привяжите оси через буфер адресов.",
    ),
]


def _word_to_obd_str(w: int) -> Optional[str]:
    if w == 0 or w == 0xFFFF:
        return None
    hi2 = (w >> 14) & 0x3
    sub_type = (w >> 12) & 0x3
    low12 = w & 0xFFF
    prefix = ("P", "C", "B", "U")[hi2]
    # Standard SAE J2012 hex digits in low12: most OEM P-codes have valid hex digits,
    # with digit2 typically 0..9 and sub_type 0..3
    d1 = (low12 >> 8) & 0xF
    d2 = (low12 >> 4) & 0xF
    d3 = low12 & 0xF
    if d1 > 9 and prefix == "P" and sub_type == 0:
        return None
    if d2 > 9 and d3 > 9:
        return None
    return f"{prefix}{sub_type}{d1:X}{d2:X}{d3:X}"


def _is_plausible_dtc_word(w: int) -> bool:
    if w == 0 or w == 0xFFFF:
        return False
    hi2 = (w >> 14) & 0x3
    sub = (w >> 12) & 0x3
    d1 = (w >> 8) & 0xF
    d2 = (w >> 4) & 0xF
    d3 = w & 0xF
    # Genuine SAE J2012 OBD-II codes encode decimal BCD digits in the lower nibbles (0..9)
    if d2 > 9 or d3 > 9:
        return False
    if hi2 == 0 and sub in (0, 1, 2) and d1 <= 9:
        return True
    if hi2 in (1, 3) and sub in (0, 1) and d1 <= 5:
        return True
    return False


def scan_dtc_tables(
    mod_data: bytes,
    ori_data: bytes,
    byte_order: ByteOrder = ByteOrder.LOHI,
) -> DtcTableScanResult:
    """
    Automatic WinOLS Pro DTC Table & Switch Mask Finder (Video #13):
    Scans `ori_data` for contiguous runs of plausible 16-bit SAE J2012 OBD codes (>= 12 codes,
    broadly ascending/grouped) and searches adjacent flash for a matching-length 8-bit switch/class table.
    """
    ref = ori_data if len(ori_data) == len(mod_data) and len(ori_data) >= 64 else mod_data
    np_u16 = "<u2" if byte_order == ByteOrder.LOHI else ">u2"

    best_run: tuple[int, int, int] = (0, 0, 0)  # (score, byte_addr, count)

    for shift in (0, 1):
        usable = ((len(ref) - shift) // 2) * 2
        if usable < 32:
            continue
        words = np.frombuffer(ref[shift : shift + usable], dtype=np_u16)
        n = len(words)
        i = 0
        while i < n - 10:
            if not _is_plausible_dtc_word(int(words[i])):
                i += 1
                continue
            j = i
            valid_cnt = 0
            zero_gaps = 0
            asc_pairs = 0
            seen: set[int] = set()
            while j < min(n, i + 1600):
                w = int(words[j])
                if w == 0 and zero_gaps < 4:
                    zero_gaps += 1
                    j += 1
                    continue
                if _is_plausible_dtc_word(w):
                    valid_cnt += 1
                    seen.add(w)
                    if j > i and w >= int(words[j - 1]):
                        asc_pairs += 1
                    j += 1
                else:
                    break

            distinct = len(seen)
            if valid_cnt >= 12 and distinct >= 10:
                asc_ratio = asc_pairs / max(1, valid_cnt - 1)
                if asc_ratio >= 0.78:
                    score = distinct * 15 + int(asc_ratio * 120)
                    if score > best_run[0]:
                        best_run = (score, shift + i * 2, j - i)
            i = max(i + 1, j)

    if best_run[0] == 0:
        return DtcTableScanResult(detected=False)

    _, table_addr, count = best_run
    table_end = table_addr + count * 2

    # Search nearby [table_end .. table_end + 0x4000] and [table_addr - 0x2000 .. table_addr] for 8-bit switch/class mask!
    mask_addr: Optional[int] = None
    search_windows = [
        (table_end, min(len(ref) - count, table_end + 0x2000)),
        (max(0, table_addr - 0x1000), max(0, table_addr - count)),
    ]
    best_mask_score = 0
    for w_start, w_end in search_windows:
        for cand in range(w_start, w_end, 2):
            blk = ref[cand : cand + count]
            if len(blk) < count:
                break
            arr = np.frombuffer(blk, dtype=np.uint8)
            # Authentic Bosch/Siemens/Denso DTC class bytes are small integers 0..15, mostly non-zero (1, 2, 3...)
            in_small = int(np.sum(arr <= 16))
            non_zero = int(np.sum((arr >= 1) & (arr <= 16)))
            if in_small == count and non_zero >= int(count * 0.65):
                # Prefer blocks surrounded by padding (0x00 or 0xFF) or aligned to 16 bytes
                align_bonus = 25 if (cand % 16 == 0) else 0
                sc = non_zero * 5 + align_bonus
                if sc > best_mask_score:
                    best_mask_score = sc
                    mask_addr = cand

    mod_words = np.frombuffer(mod_data[table_addr : table_addr + count * 2], dtype=np_u16)
    ori_words = np.frombuffer(ref[table_addr : table_addr + count * 2], dtype=np_u16)

    entries: list[DtcEntry] = []
    disabled_cnt = 0
    for idx in range(count):
        ow = int(ori_words[idx])
        mw = int(mod_words[idx])
        code_str = _word_to_obd_str(ow) or _word_to_obd_str(mw)
        if not code_str:
            continue
        c_addr = table_addr + idx * 2
        m_addr = (mask_addr + idx) if mask_addr is not None else None
        m_val = int(mod_data[m_addr]) if m_addr is not None else (1 if mw != 0 else 0)
        om_val = int(ref[m_addr]) if m_addr is not None else 1
        is_enabled = (mw != 0) and (m_val != 0)
        if not is_enabled:
            disabled_cnt += 1

        entries.append(
            DtcEntry(
                index=idx,
                code=code_str,
                raw_word=ow,
                description=DTC_DESCRIPTIONS.get(
                    code_str, f"Заводской диагностический код неисправности {code_str}"
                ),
                code_address=c_addr,
                mask_address=m_addr,
                mask_value=m_val,
                ori_mask_value=om_val,
                enabled=is_enabled,
            )
        )

    return DtcTableScanResult(
        detected=True,
        codes_table_address=table_addr,
        mask_table_address=mask_addr,
        mask_width_bytes=1,
        total_codes=len(entries),
        disabled_count=disabled_cnt,
        entries=entries,
    )


def toggle_dtc_codes(
    mod_buf: bytearray,
    ori_data: bytes,
    byte_order: ByteOrder,
    target_codes: list[str],
    enable: bool = False,
) -> DtcTableScanResult:
    """Disable (`DTC OFF` -> zero mask byte, or zero P-code if unmasked) or restore (`ON` from ORI) given DTC codes."""
    scan = scan_dtc_tables(bytes(mod_buf), ori_data, byte_order)
    if not scan.detected:
        raise ValueError("Таблица кодов ошибок DTC в данной прошивке автоматически не обнаружена.")

    wanted = {c.strip().upper() for c in target_codes if c.strip()}
    for ent in scan.entries:
        if ent.code.upper() not in wanted and "ALL" not in wanted:
            continue
        if enable:
            # Restore original P-code word and mask byte from ORI
            mod_buf[ent.code_address : ent.code_address + 2] = ori_data[
                ent.code_address : ent.code_address + 2
            ]
            if ent.mask_address is not None:
                mod_buf[ent.mask_address] = ori_data[ent.mask_address]
        else:
            # Clean WinOLS DTC OFF: zero the switch/class mask byte if found; otherwise zero the P-code word
            if ent.mask_address is not None:
                mod_buf[ent.mask_address] = 0x00
            else:
                mod_buf[ent.code_address : ent.code_address + 2] = b"\x00\x00"

    return scan_dtc_tables(bytes(mod_buf), ori_data, byte_order)


def find_parallel_maps(
    data: bytes,
    base_map: MapDefinition,
) -> list[ParallelMapCandidate]:
    """
    WinOLS Parallel Maps Finder (Video #7):
    Finds sibling maps across the firmware having identical dimensions & data_type
    and strong Pearson structural correlation or identical value bounds.
    """
    np_dt, elem_sz, _, _, _ = DTYPE_SPECS[(base_map.data_type, base_map.byte_order)]
    count = max(1, base_map.rows * base_map.cols)
    byte_len = count * elem_sz
    if count < 4 or byte_len > len(data):
        return []

    base_raw, base_phys = read_map_matrices(data, base_map)
    base_vec = base_raw.reshape(-1).astype(np.float64)
    b_min = float(np.min(base_vec))
    b_max = float(np.max(base_vec))
    b_std = float(np.std(base_vec))
    if b_std < 1e-6:
        return []

    norm_base = (base_vec - float(np.mean(base_vec))) / b_std
    candidates: list[ParallelMapCandidate] = []
    linked_set = set(base_map.duplicate_addresses)

    # Vectorized strided scan on 2-byte alignment
    step = max(2, elem_sz)
    usable = ((len(data)) // step) * step
    if step == elem_sz:
        arr = np.frombuffer(data[:usable], dtype=np_dt).astype(np.float64)
        n_pos = len(arr) - count + 1
        # Coarse pre-filter using first, middle, and last elements within reasonable tolerance
        mid = count // 2
        tol = max(25.0, (b_max - b_min) * 0.38)
        coarse = (
            (np.abs(arr[:n_pos] - base_vec[0]) <= tol)
            & (np.abs(arr[mid : mid + n_pos] - base_vec[mid]) <= tol)
            & (np.abs(arr[count - 1 : count - 1 + n_pos] - base_vec[-1]) <= tol)
        )
        idxs = np.flatnonzero(coarse).tolist()
    else:
        idxs = []

    last_accepted_addr = -byte_len * 2
    for idx in idxs:
        addr = idx * elem_sz
        if abs(addr - base_map.address) < byte_len:
            continue
        if addr - last_accepted_addr < byte_len:
            continue

        seg = arr[idx : idx + count]
        s_std = float(np.std(seg))
        if s_std < b_std * 0.35 or s_std > b_std * 2.8:
            continue
        corr = float(np.dot(norm_base, (seg - float(np.mean(seg))) / s_std) / count)
        if corr >= 0.88:
            p_vec = np.vectorize(base_map.formula.raw_to_phys, otypes=[np.float64])(seg)
            candidates.append(
                ParallelMapCandidate(
                    address=addr,
                    similarity=round(corr * 100.0, 1),
                    min_phys=round(float(np.min(p_vec)), 2),
                    max_phys=round(float(np.max(p_vec)), 2),
                    mean_phys=round(float(np.mean(p_vec)), 2),
                    already_linked=(addr in linked_set),
                )
            )
            last_accepted_addr = addr
            if len(candidates) >= 32:
                break

    return candidates


def scan_percent_maps_without_damos(
    data: bytes,
    byte_order: ByteOrder = ByteOrder.LOHI,
    existing_maps: Optional[list[MapDefinition]] = None,
) -> list[PercentMapCandidate]:
    """
    Fast Blind %-Map Hunter without Damos (Video #14):
    Detects smooth 2D matrices bounded by standard fixed-point 100% ceilings:
    - 8192 (0x2000 -> factor 100/8192 = 0.012207%)
    - 10000 (0x2710 -> factor 0.01%)
    - 1000 (0x03E8 -> factor 0.1%)
    """
    np_dt = "<u2" if byte_order == ByteOrder.LOHI else ">u2"
    usable = (len(data) // 2) * 2
    if usable < 256:
        return []

    words = np.frombuffer(data[:usable], dtype=np_dt)
    known_addrs = {m.address for m in (existing_maps or [])}

    ceilings = [
        (8192, round(100.0 / 8192.0, 6), "Duty / Pedal % [8192=100%]"),
        (10000, 0.01, "Actuator / EGR / VNT % [10000=100%]"),
    ]
    common_shapes = [(16, 16), (12, 12), (16, 12), (14, 16), (10, 10), (8, 16)]

    found: list[PercentMapCandidate] = []
    occupied: list[tuple[int, int]] = [(m.address, m.address + m.rows * m.cols * 2) for m in (existing_maps or [])]

    for ceil_val, factor, label_prefix in ceilings:
        in_range = words <= ceil_val
        # Find start indices of contiguous regions where words <= ceil_val and length >= 64 words
        padded = np.concatenate(([False], in_range, [False]))
        edges = np.flatnonzero(padded[1:] != padded[:-1])
        seg_starts = edges[0::2].tolist()
        seg_ends = edges[1::2].tolist()

        for s_idx, e_idx in zip(seg_starts, seg_ends):
            if e_idx - s_idx < 64:
                continue
            # Scan candidate matrix starts inside this valid <= ceil_val segment
            pos = s_idx
            while pos + 64 <= e_idx and len(found) < 25:
                matched_here = False
                for rows, cols in common_shapes:
                    total = rows * cols
                    if pos + total > e_idx:
                        continue
                    byte_addr = pos * 2
                    byte_end = byte_addr + total * 2
                    if byte_addr in known_addrs or any(
                        not (byte_end <= os_ or byte_addr >= oe_) for os_, oe_ in occupied
                    ):
                        continue

                    blk = words[pos : pos + total].astype(np.float64)
                    max_v = float(np.max(blk))
                    min_v = float(np.min(blk))
                    if max_v < ceil_val * 0.88 or min_v > ceil_val * 0.45:
                        continue
                    mat = blk.reshape((rows, cols))
                    row_diffs = np.abs(np.diff(mat, axis=1))
                    col_diffs = np.abs(np.diff(mat, axis=0))
                    if float(np.percentile(row_diffs, 90)) > ceil_val * 0.38:
                        continue
                    if float(np.percentile(col_diffs, 90)) > ceil_val * 0.38:
                        continue
                    plateau = float(np.mean(blk >= ceil_val * 0.95))
                    zeros = float(np.mean(blk == 0))
                    if zeros > 0.65 or plateau > 0.80 or plateau < 0.01:
                        continue

                    occupied.append((byte_addr, byte_end))
                    found.append(
                        PercentMapCandidate(
                            address=byte_addr,
                            rows=rows,
                            cols=cols,
                            raw_ceiling=ceil_val,
                            factor=factor,
                            plateau_ratio=round(plateau * 100.0, 1),
                            min_pct=round(min_v * factor, 1),
                            max_pct=round(max_v * factor, 1),
                            suggested_name=f"{label_prefix} @ 0x{byte_addr:05X}",
                        )
                    )
                    pos += total
                    matched_here = True
                    break
                if not matched_here:
                    pos += 8

    found.sort(key=lambda c: c.address)
    return found


def auto_detect_damos_offset(target_data: bytes, donor_data: bytes) -> dict[str, int | float]:
    """
    Cross-revision Damos/MapPack Auto-Offset Detector (Video #9):
    Samples high-entropy calibration blocks in `donor_data` and searches `target_data`
    within ±64 KB to determine the dominant byte shift `target_addr - donor_addr`.
    """
    n_t = len(target_data)
    n_d = len(donor_data)
    if n_t < 1024 or n_d < 1024:
        return {"detected_offset": 0, "confidence": 0.0, "matched_anchors": 0}

    votes: dict[int, int] = {}
    step = max(512, n_d // 120)
    anchor_len = 32
    search_radius = 0x10000  # ±64 KB

    for pos in range(0, n_d - anchor_len, step):
        chunk = donor_data[pos : pos + anchor_len]
        # Skip uniform padding (0xFF or 0x00)
        unique_bytes = len(set(chunk))
        if unique_bytes < 8:
            continue
        w_lo = max(0, pos - search_radius)
        w_hi = min(n_t, pos + search_radius + anchor_len)
        idx = target_data.find(chunk, w_lo, w_hi)
        if idx != -1:
            off = idx - pos
            votes[off] = votes.get(off, 0) + 1

    if not votes:
        return {"detected_offset": 0, "confidence": 0.0, "matched_anchors": 0}

    best_off, best_cnt = max(votes.items(), key=lambda kv: kv[1])
    total_votes = sum(votes.values())
    conf = round(min(1.0, best_cnt / max(3, total_votes)), 2)
    return {
        "detected_offset": best_off,
        "confidence": conf,
        "matched_anchors": best_cnt,
    }


NOREAD_TAG = b"NOREAD"


def inspect_file_protection(data: bytes) -> FileProtectionStatus:
    """Inspect whether OBD `NOREAD` tag and tuner watermark exist in the binary."""
    nr_idx = data.find(NOREAD_TAG)
    wm_prefix = b"TUNED_BY:"
    wm_idx = data.find(wm_prefix)
    wm_text = ""
    if wm_idx != -1:
        end_idx = data.find(b"\x00", wm_idx, min(len(data), wm_idx + 80))
        raw_wm = data[wm_idx + len(wm_prefix) : (end_idx if end_idx != -1 else wm_idx + 48)]
        wm_text = raw_wm.decode("utf-8", errors="ignore").strip("\xff ")
    return FileProtectionStatus(
        noread_active=(nr_idx != -1),
        noread_address=(nr_idx if nr_idx != -1 else None),
        watermark_text=wm_text,
        watermark_address=(wm_idx if wm_idx != -1 else None),
    )


def apply_file_protection(
    buf: bytearray,
    ori_data: bytes,
    enable_noread: bool = True,
    watermark: str = "",
) -> FileProtectionStatus:
    """
    WinOLS File Protection (Video #12):
    Safely injects or removes standard flasher `NOREAD` marker + tuner author tag
    inside a safe unused padding area (`0xFF` run >= 96 bytes away from sector checksums).
    """
    # First clean any existing markers back to ORI bytes if present
    cur = inspect_file_protection(bytes(buf))
    if cur.noread_address is not None and cur.noread_address + 16 <= len(ori_data):
        a = cur.noread_address
        buf[a : a + 16] = ori_data[a : a + 16]
    if cur.watermark_address is not None and cur.watermark_address + 64 <= len(ori_data):
        a = cur.watermark_address
        buf[a : a + 64] = ori_data[a : a + 64]

    if not enable_noread and not watermark.strip():
        return inspect_file_protection(bytes(buf))

    # Find safe 128-byte 0xFF padding block not touching last 32 bytes of any 64KB sector
    pad_target = b"\xff" * 128
    safe_addr: Optional[int] = None
    pos = 0x1000
    while pos < len(buf) - 256:
        idx = buf.find(pad_target, pos)
        if idx == -1:
            break
        in_sector_tail = (idx % 0x10000) > 0xFF40 or ((idx + 128) % 0x10000) < 0x40
        if not in_sector_tail and ori_data[idx : idx + 128] == pad_target:
            safe_addr = idx + 16
            break
        pos = idx + 128

    if safe_addr is None:
        raise ValueError("В прошивке не найдено свободной пустой области (0xFF) для безопасной вставки маркера защиты.")

    cursor = safe_addr
    if enable_noread:
        marker = b"0000NOREAD0000\x00"
        buf[cursor : cursor + len(marker)] = marker
        cursor += 24

    clean_wm = watermark.strip()[:40]
    if clean_wm:
        wm_bytes = f"TUNED_BY:{clean_wm}\x00".encode("utf-8")
        buf[cursor : cursor + len(wm_bytes)] = wm_bytes

    return inspect_file_protection(bytes(buf))



# ---------------------------------------------------------------------------
# Built-in Modular WinOLS Plugin Registry (OLS220..OLS1023 Equivalents)
# ---------------------------------------------------------------------------
class OlsPluginInfo(BaseModel):
    code: str
    category: Literal["checksum", "importer", "automation"]
    name: str
    supported_targets: str
    status: Literal["installed_builtin", "ready"] = "installed_builtin"


class DataAreaBlock(BaseModel):
    area_type: Literal["boot_vectors", "program_code", "calibration_data", "empty_padding"]
    title: str
    start_address: int
    end_address: int
    size_kb: float
    fill_percent: float


OLS_PLUGINS_CATALOG: list[OlsPluginInfo] = [
    OlsPluginInfo(
        code="OLS220 / OLS260",
        category="checksum",
        name="Bosch TDI C167 & EDC16 MPC5xx Checksums",
        supported_targets="EDC15C2/P+/V/M (Sum32+Inverse), EDC16U1/U34/C34/CP33 (CRC32 & Sum32)",
    ),
    OlsPluginInfo(
        code="OLS807 / OLS830",
        category="checksum",
        name="Bosch MED17 / EDC17 TriCore & MD1/MG1 Sector Checksums",
        supported_targets="TC1766 / TC1796 / TC1797 / TC275 / TC298 IEEE CRC32 & Sector Blocks",
    ),
    OlsPluginInfo(
        code="OLS818 / OLS824",
        category="checksum",
        name="Siemens/Continental Simos & Delphi DCM Checksums",
        supported_targets="Simos 8/12/18, SID208/305/807, Delphi DCM3.4/3.5/3.7/6.2",
    ),
    OlsPluginInfo(
        code="OLS521",
        category="importer",
        name="ASAM MCD-2 MC (.A2L) & Classic Damos (.DAM) Importer",
        supported_targets=".a2l, .dam, .damos (RAT_FUNC, LINEAR, COM_AXIS, STD_AXIS, FIX_AXIS)",
    ),
    OlsPluginInfo(
        code="OLS526",
        category="importer",
        name="TunerPro XDF Importer & Exporter",
        supported_targets=".xdf (1D/2D/3D tables, embedded axes, math equations)",
    ),
    OlsPluginInfo(
        code="OLS1012",
        category="importer",
        name="ETAS INCA Calibration Parameter (.DCM) Importer",
        supported_targets=".dcm (KONSERVIERUNG_FORMAT 2.0: FESTWERT, KENNLINIE, KENNFELD)",
    ),
    OlsPluginInfo(
        code="OLS1000",
        category="importer",
        name="Intel I32HEX & Motorola S-Record Transcoder",
        supported_targets=".bin, .ori, .mod, .hex, .ihx, .s19, .s28, .s37, .srec",
    ),
    OlsPluginInfo(
        code="OLS540",
        category="automation",
        name="Автопереводчик инженерных терминов Damos (DE → RU / EN)",
        supported_targets="Автоматический перевод немецких названий карт и осей Bosch/VAG на русский язык",
    ),
    OlsPluginInfo(
        code="OLS550",
        category="automation",
        name="Анализатор областей памяти Flash (Data Areas)",
        supported_targets="Разметка Boot / Программный код MCU / Калибровки / Пустой паддинг 0xFF",
    ),
]

DE_TO_RU_TERMS: list[tuple[str, str]] = [
    ("fahrerwunsch", "Запрос водителя / Педаль"),
    ("drehmomentbegrenzung", "Ограничитель крутящего момента"),
    ("momentenbegrenzung", "Ограничитель момента"),
    ("rauchbegrenzung", "Карта дымности AFR"),
    ("ladedruckbegrenzung", "Ограничитель наддува"),
    ("sollladedruck", "Целевой наддув"),
    ("ladedruck", "Давление наддува"),
    ("spritzbeginn", "Угол начала впрыска SOI"),
    ("förderbeginn", "Начало подачи"),
    ("ansteuerdauer", "Длительность импульса форсунок"),
    ("einspritzmenge", "Цикловая подача топлива"),
    ("raildruck", "Давление топлива в рампе Rail"),
    ("abgasrückführung", "Рециркуляция ОГ EGR"),
    ("abgasrueckfuehrung", "Рециркуляция ОГ EGR"),
    ("luftmasse", "Массовый расход воздуха MAF"),
    ("motordrehzahl", "Обороты двигателя RPM"),
    ("drehzahl", "Обороты RPM"),
    ("kühlmitteltemperatur", "Температура ОЖ ECT"),
    ("kuehlmitteltemperatur", "Температура ОЖ ECT"),
    ("ansauglufttemperatur", "Температура воздуха на впуске IAT"),
    ("atmosphärendruck", "Атмосферное давление"),
    ("umgebungsdruck", "Атмосферное давление"),
    ("zündwinkel", "Угол опережения зажигания УОЗ"),
    ("zuendwinkel", "Угол опережения зажигания УОЗ"),
    ("drosselklappe", "Дроссельная заслонка"),
    ("kennfeld", "3D-карта"),
    ("kennlinie", "2D-кривая"),
    ("festwert", "Константа"),
]


def translate_maps_de_to_ru(maps: list[MapDefinition]) -> int:
    """OLS540 Equivalent: Translate German Bosch/Continental Damos map & axis names to Russian."""
    translated = 0
    for m in maps:
        low = m.name.lower()
        additions: list[str] = []
        for de_word, ru_word in DE_TO_RU_TERMS:
            if de_word in low and ru_word.lower() not in low:
                additions.append(ru_word)
        if additions:
            m.name = f"{m.name} [{', '.join(additions[:2])}]"
            translated += 1
        for ax in (m.x_axis, m.y_axis):
            ax_low = ax.name.lower()
            for de_word, ru_word in DE_TO_RU_TERMS:
                if de_word in ax_low and ru_word.lower() not in ax_low:
                    ax.name = f"{ax.name} ({ru_word})"
                    break
    return translated


def analyze_flash_data_areas(data: bytes, maps: list[MapDefinition]) -> list[DataAreaBlock]:
    """OLS550 Equivalent: Classify firmware regions into Boot, Code, Calibrations, and Padding."""
    total = len(data)
    if total == 0:
        return []
    block_sz = max(4096, (total // 16 // 4096) * 4096 or 4096)
    map_ranges = [(m.address, m.address + max(2, m.rows * m.cols * 2)) for m in maps]

    raw_blocks: list[tuple[str, int, int, float]] = []
    for start in range(0, total, block_sz):
        end = min(total, start + block_sz)
        chunk = data[start:end]
        arr = np.frombuffer(chunk, dtype=np.uint8)
        pad_ff = float(np.mean((arr == 0xFF) | (arr == 0x00)))
        has_maps = any(not (end <= ms or start >= me) for ms, me in map_ranges)

        if pad_ff >= 0.92:
            kind = "empty_padding"
        elif has_maps:
            kind = "calibration_data"
        elif start < min(0x10000, total // 8):
            kind = "boot_vectors"
        else:
            kind = "program_code"
        raw_blocks.append((kind, start, end, round((1.0 - pad_ff) * 100.0, 1)))

    # Merge adjacent blocks of identical type
    merged: list[DataAreaBlock] = []
    titles = {
        "boot_vectors": "Bootloader & Таблица векторов прерываний MCU",
        "program_code": "Исполняемый программный код ЭБУ (Flash Code)",
        "calibration_data": "Сектор калибровочных карт и осей (Data Area)",
        "empty_padding": "Свободная пустая область Flash (0xFF / 0x00)",
    }
    for kind, s, e, fill in raw_blocks:
        if merged and merged[-1].area_type == kind:
            prev = merged[-1]
            prev.end_address = e
            prev.size_kb = round((prev.end_address - prev.start_address) / 1024.0, 1)
        else:
            merged.append(
                DataAreaBlock(
                    area_type=kind,  # type: ignore[arg-type]
                    title=titles[kind],
                    start_address=s,
                    end_address=e,
                    size_kb=round((e - s) / 1024.0, 1),
                    fill_percent=fill,
                )
            )
    return merged
