export type DataType = 'u8' | 'i8' | 'u16' | 'i16' | 'u32' | 'i32' | 'f32';
export type ByteOrder = 'lohi' | 'hilo';
export type MatrixLayout = 'row_major' | 'col_major';
export type AxisSource = 'index' | 'fixed' | 'address';

export interface FormulaSpec {
  factor: number;
  denominator?: number;
  offset: number;
  reciprocal?: boolean;
  is_rational: boolean;
  coeffs: [number, number, number, number, number, number];
  precision: number;
}

export interface AxisDefinition {
  name: string;
  description?: string;
  unit: string;
  signature_id?: string;
  length: number;
  source: AxisSource;
  address: number | null;
  data_type: DataType;
  byte_order: ByteOrder;
  formula: FormulaSpec;
  fixed_values: number[];
  descriptor_id: number | null;
  reversed?: boolean;
  number_format?: 'decimal' | 'hex' | 'binary' | 'signed';
}

export interface MapDefinition {
  id: string;
  name: string;
  category: string;
  description: string;
  unit: string;
  dimensions: 1 | 2 | 3;
  address: number;
  rows: number;
  cols: number;
  layout: MatrixLayout;
  data_type: DataType;
  byte_order: ByteOrder;
  formula: FormulaSpec;
  x_axis: AxisDefinition;
  y_axis: AxisDefinition;
  min_phys: number | null;
  max_phys: number | null;
  duplicate_addresses: number[];
  confidence: number;
  source: 'manual' | 'a2l' | 'damos' | 'xdf' | 'scanner' | 'preset';
  signature_id: string;
  data_source: string;
  skip_bytes: number;
  skip_bytes_per_line?: number;
  number_format: 'decimal' | 'hex' | 'binary' | 'signed';
  show_sign?: boolean;
  show_diff?: boolean;
  show_orig?: boolean;
  show_percent?: boolean;
  right_panel?: 'bars' | 'none';
  comment?: string;
  offset_map_id?: string | null;
  epson_factor: number;
  stat_address: number | null;
}

export interface EcuIdentification {
  ecu_brand: string;
  ecu_family: string;
  hw_number: string;
  sw_number: string;
  part_number: string;
  detected_mcu_hint: string;
  suggested_byte_order: ByteOrder;
  suggested_data_type: DataType;
  file_size: number;
  ascii_strings: string[];
}

export interface FirmwareVersionInfo {
  id: string;
  name: string;
  description: string;
  created_at: string;
  parent_id: string | null;
  modified_bytes_count: number;
  sha256: string;
}

export interface CustomChecksumRange {
  id: string;
  name: string;
  algorithm: 'sum8' | 'sum16' | 'sum32' | 'xor16' | 'crc16' | 'crc32';
  byte_order: ByteOrder;
  start_address: number;
  end_address: number;
  checksum_address: number;
  complement: 'none' | 'ones' | 'twos';
}

export interface ChecksumBlockResult {
  plugin_id: string;
  name: string;
  algorithm: string;
  start_address: number;
  end_address: number;
  checksum_address: number;
  stored_value: string;
  calculated_value: string;
  valid: boolean;
  fixable: boolean;
}

export interface ProjectSummary {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
  original_filename: string;
  ecu_info: EcuIdentification;
  versions: FirmwareVersionInfo[];
  active_version_id: string;
  maps_count: number;
  custom_checksums: CustomChecksumRange[];
  can_undo?: boolean;
  can_redo?: boolean;
}

export interface DetailedDiffZone {
  index: number;
  start: number;
  end: number;
  compare_start: number;
  length: number;
  changed_bytes: number;
  map_id: string | null;
  map_name: string;
  map_category: string;
  preview_a: number[];
  preview_b: number[];
  max_abs_delta: number;
}

export interface CompareSummaryResponse {
  total_size_a: number;
  total_size_b: number;
  changed_bytes: number;
  zones_count: number;
  zones: DetailedDiffZone[];
}

export type ComparePatchMode =
  | 'copy_b_to_a'
  | 'restore_ori'
  | 'delta_b_minus_ori'
  | 'percent_b_vs_ori';

export interface SearchHit {
  address: number;
  length_bytes: number;
  matched_text: string;
  context_hex: string;
  map_id: string | null;
  map_name: string;
  map_position?: string;
  overlapping_maps?: string[];
  is_modified_vs_ori: boolean;
}

export interface DtcEntry {
  index: number;
  code: string;
  raw_word: number;
  description: string;
  code_address: number;
  mask_address: number | null;
  mask_value: number;
  ori_mask_value: number;
  enabled: boolean;
}

export interface DtcTableScanResult {
  detected: boolean;
  codes_table_address: number;
  mask_table_address: number | null;
  mask_width_bytes: number;
  total_codes: number;
  disabled_count: number;
  entries: DtcEntry[];
}

export interface ParallelMapCandidate {
  address: number;
  similarity: number;
  min_phys: number;
  max_phys: number;
  mean_phys: number;
  already_linked: boolean;
}

export interface PercentMapCandidate {
  address: number;
  rows: number;
  cols: number;
  raw_ceiling: number;
  factor: number;
  plateau_ratio: number;
  min_pct: number;
  max_pct: number;
  suggested_name: string;
}

export interface FileProtectionStatus {
  noread_active: boolean;
  noread_address: number | null;
  watermark_text: string;
  watermark_address: number | null;
}

export interface FunktionsrahmenItem {
  code: string;
  ecu_platform: string;
  title_ru: string;
  unit: string;
  typical_factor: string;
  safety_note: string;
}

export interface OlsPluginInfo {
  code: string;
  category: 'checksum' | 'importer' | 'automation';
  name: string;
  supported_targets: string;
  status: 'installed_builtin' | 'ready';
}

export interface DataAreaBlock {
  area_type: 'boot_vectors' | 'program_code' | 'calibration_data' | 'empty_padding';
  title: string;
  start_address: number;
  end_address: number;
  size_kb: number;
  fill_percent: number;
}

export interface MapDataPayload {
  map_def: MapDefinition;
  x_values: number[];
  y_values: number[];
  raw_matrix: number[][];
  phys_matrix: number[][];
  ori_raw_matrix: number[][];
  ori_phys_matrix: number[][];
  delta_matrix: number[][];
  percent_matrix: number[][];
  modified_cells: number;
}

export interface DiffRange {
  start: number;
  end: number;
  length: number;
}

export type MathOpType =
  | 'add'
  | 'multiply'
  | 'percent'
  | 'set'
  | 'smooth'
  | 'interpolate_2d'
  | 'interpolate_row'
  | 'interpolate_col'
  | 'restore_ori';

export interface ChecksumPreset {
  id: string;
  name: string;
  ecu_platform: string;
  description: string;
  algorithm: 'sum8' | 'sum16' | 'sum32' | 'xor16' | 'crc16' | 'crc32';
  byte_order: ByteOrder;
  start_address: number;
  end_address: number;
  checksum_address: number;
  complement: 'none' | 'ones' | 'twos';
  applies_to: string[];
}

export interface MapStatsResponse {
  map_id: string;
  map_name: string;
  rows: number;
  cols: number;
  count: number;
  min: number;
  max: number;
  mean: number;
  std: number;
  percentiles: { p25: number; p50: number; p75: number; p90: number };
  data_type: DataType;
  byte_order: ByteOrder;
  unit: string;
}

export interface BatchMapMathTarget {
  map_id: string;
  cells?: [number, number][] | null;
  value?: number | null;
}

export interface BatchMathResult {
  map_id: string;
  modified_cells: number;
  status: string;
}

export interface MapCopyValuesRequest {
  from_map_id: string;
  to_map_id: string;
  cells?: [number, number][] | null;
  write_physical?: boolean;
}


export type ScriptTransferMode = 'absolute' | 'difference' | 'percent';

export interface ScriptApplicability {
  script_id: string;
  name: string;
  description: string;
  created_at: string;
  ecu_family: string;
  sw_number: string;
  file_size: number;
  areas_count: number;
  total_bytes: number;
  transfer_mode: ScriptTransferMode;
  allow_mode_override: boolean;
  applicable: boolean;
  already_applied: boolean;
  matched_areas: number;
  detected_shift: number;
  reason: string;
}

export interface ScriptCandidatesResponse {
  data_areas: {
    index: number;
    start: number;
    end: number;
    length: number;
    map_name: string;
  }[];
  changed_maps: {
    id: string;
    name: string;
    address: number;
    size: string;
    byte_length: number;
  }[];
  total_changed_bytes: number;
}
