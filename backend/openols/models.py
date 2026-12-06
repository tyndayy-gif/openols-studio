"""Core data models for universal ECU firmware editing, maps, axes, projects, and checksums."""

from __future__ import annotations

from enum import Enum
from typing import Literal, Optional
from pydantic import BaseModel, Field


class DataType(str, Enum):
    U8 = "u8"
    I8 = "i8"
    U16 = "u16"
    I16 = "i16"
    U32 = "u32"
    I32 = "i32"
    F32 = "f32"


class ByteOrder(str, Enum):
    LOHI = "lohi"  # Little-Endian (Infineon C167, TriCore TC17xx/TC2xx/TC3xx, ARM, x86)
    HILO = "hilo"  # Big-Endian (Motorola 68k, PowerPC MPC5xx/SPC56, Renesas SH705x)


class MatrixLayout(str, Enum):
    ROW_MAJOR = "row_major"  # ASAM ROW_DIR
    COL_MAJOR = "col_major"  # ASAM COLUMN_DIR


class AxisSource(str, Enum):
    INDEX = "index"      # Simple 0..N-1 indices
    FIXED = "fixed"      # Explicit physical axis breakpoints stored in definition
    ADDRESS = "address"  # Read axis breakpoints from binary firmware at address


class FormulaSpec(BaseModel):
    """
    Universal physical conversion formula supporting both:
    1. Linear WinOLS style: phys = raw * factor + offset
    2. ASAM MCD-2 MC RAT_FUNC: R(phys) -> raw or direct rational evaluation
       When is_rational=False: phys = raw * factor + offset (and raw = (phys - offset) / factor)
       When is_rational=True (ASAM P(x)/Q(x) mapping phys->raw, or direct raw->phys):
         Follows ASAM RAT_FUNC coefficients (a, b, c, d, e, f) where raw = (a*phys^2 + b*phys + c)/(d*phys^2 + e*phys + f).
         For linear/reciprocal cases (a=0, d=0): phys = (c - f * raw) / (e * raw - b).
    """

    factor: float = 1.0
    denominator: float = 1.0
    offset: float = 0.0
    reciprocal: bool = False
    is_rational: bool = False
    coeffs: tuple[float, float, float, float, float, float] = (0.0, 1.0, 0.0, 0.0, 0.0, 1.0)
    precision: int = 2

    def _eff_factor(self) -> float:
        den = self.denominator if abs(self.denominator) > 1e-15 else 1.0
        return self.factor / den

    def raw_to_phys(self, raw: float) -> float:
        if not self.is_rational:
            eff = self._eff_factor()
            if self.reciprocal:
                if abs(raw) < 1e-15:
                    return self.offset
                return (eff / raw) + self.offset
            return raw * eff + self.offset
        a, b, c, d, e, f = self.coeffs
        if abs(a) < 1e-15 and abs(d) < 1e-15:
            denom = e * raw - b
            if abs(denom) < 1e-15:
                return 0.0
            return (c - f * raw) / denom
        # General fallback evaluation if direct polynomial
        denom_q = d * (raw ** 2) + e * raw + f
        if abs(denom_q) < 1e-15:
            return 0.0
        return (a * (raw ** 2) + b * raw + c) / denom_q

    def phys_to_raw(self, phys: float) -> float:
        if not self.is_rational:
            eff = self._eff_factor()
            if self.reciprocal:
                diff = phys - self.offset
                if abs(diff) < 1e-15:
                    return 0.0
                return eff / diff
            if abs(eff) < 1e-15:
                return phys - self.offset
            return (phys - self.offset) / eff
        a, b, c, d, e, f = self.coeffs
        denom = d * (phys ** 2) + e * phys + f
        if abs(denom) < 1e-15:
            return 0.0
        return (a * (phys ** 2) + b * phys + c) / denom


class AxisDefinition(BaseModel):
    name: str = "Axis"
    description: str = ""
    unit: str = ""
    signature_id: str = ""
    length: int = 1
    source: AxisSource = AxisSource.INDEX
    address: Optional[int] = None
    data_type: DataType = DataType.U16
    byte_order: ByteOrder = ByteOrder.LOHI
    formula: FormulaSpec = Field(default_factory=FormulaSpec)
    fixed_values: list[float] = Field(default_factory=list)
    descriptor_id: Optional[int] = None
    reversed: bool = False
    number_format: Literal["decimal", "hex", "binary", "signed"] = "decimal"


class MapDefinition(BaseModel):
    id: str
    name: str
    category: str = "Uncategorized"
    description: str = ""
    unit: str = ""
    dimensions: Literal[1, 2, 3] = 3  # 1=Scalar/Switch, 2=Curve(1D), 3=Map(2D surface)
    address: int
    rows: int = 1
    cols: int = 1
    layout: MatrixLayout = MatrixLayout.ROW_MAJOR
    data_type: DataType = DataType.U16
    byte_order: ByteOrder = ByteOrder.LOHI
    formula: FormulaSpec = Field(default_factory=FormulaSpec)
    x_axis: AxisDefinition = Field(default_factory=AxisDefinition)
    y_axis: AxisDefinition = Field(default_factory=AxisDefinition)
    min_phys: Optional[float] = None
    max_phys: Optional[float] = None
    duplicate_addresses: list[int] = Field(default_factory=list)
    confidence: float = 1.0
    source: Literal["manual", "a2l", "damos", "xdf", "scanner", "preset"] = "manual"
    signature_id: str = ""
    data_source: str = ""
    skip_bytes: int = 0
    skip_bytes_per_line: int = 0
    number_format: Literal["decimal", "hex", "binary", "signed"] = "decimal"
    show_sign: bool = False
    show_diff: bool = False
    show_orig: bool = False
    show_percent: bool = False
    right_panel: Literal["bars", "none"] = "bars"
    comment: str = ""
    offset_map_id: Optional[str] = None
    epson_factor: float = 0.0
    stat_address: Optional[int] = None


class EcuIdentification(BaseModel):
    ecu_brand: str = "Universal / Unknown"
    ecu_family: str = "Generic Binary"
    hw_number: str = ""
    sw_number: str = ""
    part_number: str = ""
    detected_mcu_hint: str = ""
    suggested_byte_order: ByteOrder = ByteOrder.LOHI
    suggested_data_type: DataType = DataType.U16
    file_size: int = 0
    ascii_strings: list[str] = Field(default_factory=list)


class FirmwareVersionInfo(BaseModel):
    id: str
    name: str
    description: str = ""
    created_at: str
    parent_id: Optional[str] = None
    modified_bytes_count: int = 0
    sha256: str = ""


class CustomChecksumRange(BaseModel):
    id: str
    name: str
    algorithm: Literal["sum8", "sum16", "sum32", "xor16", "crc16", "crc32"] = "sum32"
    byte_order: ByteOrder = ByteOrder.LOHI
    start_address: int
    end_address: int
    checksum_address: int
    complement: Literal["none", "ones", "twos"] = "none"


class ChecksumBlockResult(BaseModel):
    plugin_id: str
    name: str
    algorithm: str
    start_address: int
    end_address: int
    checksum_address: int
    stored_value: str
    calculated_value: str
    valid: bool
    fixable: bool = True


class ProjectSummary(BaseModel):
    id: str
    name: str
    created_at: str
    updated_at: str
    original_filename: str
    ecu_info: EcuIdentification
    versions: list[FirmwareVersionInfo]
    active_version_id: str
    maps_count: int
    custom_checksums: list[CustomChecksumRange] = Field(default_factory=list)
    can_undo: bool = False
    can_redo: bool = False


class DetailedDiffZone(BaseModel):
    index: int
    start: int
    end: int
    compare_start: int
    length: int
    changed_bytes: int
    map_id: Optional[str] = None
    map_name: str = ""
    map_category: str = ""
    preview_a: list[float] = Field(default_factory=list)
    preview_b: list[float] = Field(default_factory=list)
    max_abs_delta: float = 0.0


class SearchHit(BaseModel):
    address: int
    length_bytes: int
    matched_text: str
    context_hex: str
    map_id: Optional[str] = None
    map_name: str = ""
    map_position: str = ""
    overlapping_maps: list[str] = Field(default_factory=list)
    is_modified_vs_ori: bool = False


class MapDataPayload(BaseModel):
    map_def: MapDefinition
    x_values: list[float]
    y_values: list[float]
    raw_matrix: list[list[float]]
    phys_matrix: list[list[float]]
    ori_raw_matrix: list[list[float]]
    ori_phys_matrix: list[list[float]]
    delta_matrix: list[list[float]]
    percent_matrix: list[list[float]]
    modified_cells: int


class MapUpdateRequest(BaseModel):
    phys_matrix: Optional[list[list[float]]] = None
    raw_matrix: Optional[list[list[float]]] = None
    sync_duplicates: bool = False


class MathOperationRequest(BaseModel):
    operation: Literal[
        "add",
        "multiply",
        "percent",
        "set",
        "smooth",
        "interpolate_2d",
        "interpolate_row",
        "interpolate_col",
        "restore_ori",
    ]
    value: float = 0.0
    cells: list[tuple[int, int]] = Field(default_factory=list)
    sync_duplicates: bool = False


class BatchMapMathTarget(BaseModel):
    map_id: str
    cells: Optional[list[tuple[int, int]]] = None
    value: Optional[float] = None


class BatchMathRequest(BaseModel):
    operation: Literal[
        "add",
        "multiply",
        "percent",
        "set",
        "smooth",
        "interpolate_2d",
        "interpolate_row",
        "interpolate_col",
        "restore_ori",
    ]
    value: float = 0.0
    cells: list[tuple[int, int]] = Field(default_factory=list)
    sync_duplicates: bool = False
    targets: list[BatchMapMathTarget] = Field(default_factory=list)


class BatchMathResult(BaseModel):
    map_id: str
    modified_cells: int
    status: str


class MapCopyValuesRequest(BaseModel):
    from_map_id: str
    to_map_id: str
    cells: Optional[list[tuple[int, int]]] = None  # empty = all cells
    write_physical: bool = True
