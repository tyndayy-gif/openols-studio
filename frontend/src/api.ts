import type {
  BatchMathResult,
  ByteOrder,
  ChecksumBlockResult,
  ChecksumPreset,
  ComparePatchMode,
  CompareSummaryResponse,
  DataAreaBlock,
  DataType,
  DiffRange,
  DtcTableScanResult,
  FileProtectionStatus,
  FirmwareVersionInfo,
  FunktionsrahmenItem,
  MapCopyValuesRequest,
  MapDataPayload,
  MapDefinition,
  MapStatsResponse,
  MathOpType,
  OlsPluginInfo,
  ParallelMapCandidate,
  PercentMapCandidate,
  ProjectSummary,
  ScriptApplicability,
  ScriptCandidatesResponse,
  ScriptTransferMode,
  SearchHit,
} from './types';

const runtimeApiPort =
  typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search).get('apiPort') || '18765'
    : '18765';

export const API_BASE = `http://127.0.0.1:${runtimeApiPort}/api`;

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${url}`, init);
  if (!res.ok) {
    let errText = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      errText = data.detail || errText;
    } catch {
      // ignore json parse failure
    }
    throw new Error(errText);
  }
  return res.json() as Promise<T>;
}

export function decodeBase64Bytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function dataTypeByteSize(dt: DataType): number {
  if (dt === 'u8' || dt === 'i8') return 1;
  if (dt === 'u16' || dt === 'i16') return 2;
  return 4;
}

export function readValueAt(
  bytes: Uint8Array,
  offset: number,
  dt: DataType,
  order: ByteOrder
): number | null {
  const sz = dataTypeByteSize(dt);
  if (offset < 0 || offset + sz > bytes.length) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset + offset, sz);
  const le = order === 'lohi';
  switch (dt) {
    case 'u8':
      return dv.getUint8(0);
    case 'i8':
      return dv.getInt8(0);
    case 'u16':
      return dv.getUint16(0, le);
    case 'i16':
      return dv.getInt16(0, le);
    case 'u32':
      return dv.getUint32(0, le);
    case 'i32':
      return dv.getInt32(0, le);
    case 'f32':
      return dv.getFloat32(0, le);
  }
}

export const api = {
  health: () =>
    requestJson<{ status: string; engine: string; samples_dir: string; projects_count: number }>(
      '/health'
    ),

  listProjects: () => requestJson<ProjectSummary[]>('/projects'),

  getProject: (projectId: string) => requestJson<ProjectSummary>(`/projects/${projectId}`),

  createDemoProject: (loadA2l = true) =>
    requestJson<ProjectSummary>(`/projects/demo?load_a2l_definitions=${loadA2l}`, {
      method: 'POST',
    }),

  uploadProject: async (file: File, name: string, autoScan: boolean) => {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('name', name);
    fd.append('auto_scan', String(autoScan));
    return requestJson<ProjectSummary>('/projects', { method: 'POST', body: fd });
  },

  deleteProject: (projectId: string) =>
    requestJson<{ deleted: boolean }>(`/projects/${projectId}`, { method: 'DELETE' }),

  switchVersion: (projectId: string, versionId: string) =>
    requestJson<ProjectSummary>(`/projects/${projectId}/active-version`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version_id: versionId }),
    }),

  createVersion: async (
    projectId: string,
    name: string,
    description: string,
    sourceVersionId: string,
    file?: File
  ) => {
    const fd = new FormData();
    fd.append('name', name);
    fd.append('description', description);
    fd.append('source_version_id', sourceVersionId);
    if (file) fd.append('file', file);
    return requestJson<FirmwareVersionInfo>(`/projects/${projectId}/versions`, {
      method: 'POST',
      body: fd,
    });
  },

  transferDeltas: (
    projectId: string,
    sourceVersionId: string,
    mode: 'absolute_diff' | 'overwrite' = 'absolute_diff'
  ) =>
    requestJson<ProjectSummary>(`/projects/${projectId}/delta-transfer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source_version_id: sourceVersionId, mode }),
    }),

  undo: (projectId: string) =>
    requestJson<ProjectSummary>(`/projects/${projectId}/undo`, { method: 'POST' }),

  redo: (projectId: string) =>
    requestJson<ProjectSummary>(`/projects/${projectId}/redo`, { method: 'POST' }),

  getBinarySlice: async (
    projectId: string,
    offset: number,
    length: number,
    compareVersionId = 'ori',
    compareProjectId?: string | null,
    compareOffset = 0,
    versionId?: string | null
  ) => {
    const params = new URLSearchParams({
      offset: String(offset),
      length: String(length),
      compare_version_id: compareVersionId,
      compare_offset: String(compareOffset),
    });
    if (versionId) {
      params.set('version_id', versionId);
    }
    if (compareProjectId) {
      params.set('compare_project_id', compareProjectId);
    }
    const raw = await requestJson<{
      offset: number;
      length: number;
      total_size: number;
      compare_total_size?: number;
      active_b64: string;
      compare_b64: string;
    }>(`/projects/${projectId}/binary-slice?${params.toString()}`);
    return {
      offset: raw.offset,
      length: raw.length,
      totalSize: raw.total_size,
      compareTotalSize: raw.compare_total_size ?? raw.total_size,
      activeBytes: decodeBase64Bytes(raw.active_b64),
      compareBytes: decodeBase64Bytes(raw.compare_b64),
    };
  },

  getCompareSummary: (
    projectId: string,
    compareVersionId = 'ori',
    compareProjectId?: string | null,
    compareOffset = 0,
    dataType: DataType = 'u16',
    byteOrder: ByteOrder = 'lohi'
  ) => {
    const params = new URLSearchParams({
      compare_version_id: compareVersionId,
      compare_offset: String(compareOffset),
      data_type: dataType,
      byte_order: byteOrder,
    });
    if (compareProjectId) {
      params.set('compare_project_id', compareProjectId);
    }
    return requestJson<CompareSummaryResponse>(
      `/projects/${projectId}/compare-summary?${params.toString()}`
    );
  },

  applyComparePatch: (
    projectId: string,
    payload: {
      compare_project_id?: string | null;
      compare_version_id: string;
      compare_offset: number;
      start_address: number;
      end_address: number;
      mode: ComparePatchMode;
      data_type: DataType;
      byte_order: ByteOrder;
    }
  ) =>
    requestJson<ProjectSummary>(`/projects/${projectId}/compare-patch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  searchFirmware: (
    projectId: string,
    payload: {
      query: string;
      mode: 'dtc' | 'values' | 'hex' | 'ascii';
      data_type: DataType;
      byte_order: ByteOrder;
      max_hits?: number;
      skip_bytes?: number;
    }
  ) =>
    requestJson<SearchHit[]>(`/projects/${projectId}/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  writeDirectValues: (
    projectId: string,
    address: number,
    dataType: DataType,
    byteOrder: ByteOrder,
    values: number[],
    versionId?: string
  ) =>
    requestJson<{ written_bytes: number }>(`/projects/${projectId}/write-bytes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        address,
        data_type: dataType,
        byte_order: byteOrder,
        values,
        version_id: versionId,
      }),
    }),

  getDiffs: (projectId: string, compareVersionId = 'ori') =>
    requestJson<{ count: number; ranges: DiffRange[] }>(
      `/projects/${projectId}/diffs?compare_version_id=${compareVersionId}`
    ),

  listMaps: (projectId: string) => requestJson<MapDefinition[]>(`/projects/${projectId}/maps`),

  scanMaps: (projectId: string, byteOrder: ByteOrder, includeHeaderless = true) =>
    requestJson<MapDefinition[]>(`/projects/${projectId}/scan-maps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        byte_order: byteOrder,
        include_headerless: includeHeaderless,
        link_duplicates: true,
        replace_scanner_maps: true,
      }),
    }),

  importDefinitions: async (
    projectId: string,
    file: File,
    addressOffset = 0,
    replaceExisting = false,
    options?: {
      namePrefix?: string;
      avoidDuplicates?: boolean;
      ignoreAxis?: boolean;
      ignoreTexts?: boolean;
    }
  ) => {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('address_offset', String(addressOffset));
    fd.append('replace_existing', String(replaceExisting));
    fd.append('name_prefix', options?.namePrefix ?? '');
    fd.append('avoid_duplicates', String(options?.avoidDuplicates ?? true));
    fd.append('ignore_axis', String(options?.ignoreAxis ?? false));
    fd.append('ignore_texts', String(options?.ignoreTexts ?? false));
    return requestJson<MapDefinition[]>(`/projects/${projectId}/import-definitions`, {
      method: 'POST',
      body: fd,
    });
  },

  createMapFromSelection: (
    projectId: string,
    payload: {
      name: string;
      category: string;
      unit: string;
      address: number;
      rows: number;
      cols: number;
      data_type: DataType;
      byte_order: ByteOrder;
      factor: number;
      offset: number;
      precision: number;
    }
  ) =>
    requestJson<MapDefinition>(`/projects/${projectId}/maps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  updateMapDef: (projectId: string, mapId: string, updated: MapDefinition) =>
    requestJson<MapDefinition>(`/projects/${projectId}/maps/${mapId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updated),
    }),

  deleteMap: (projectId: string, mapId: string) =>
    requestJson<{ deleted: boolean }>(`/projects/${projectId}/maps/${mapId}`, {
      method: 'DELETE',
    }),

  getMapData: (projectId: string, mapId: string, versionId?: string) =>
    requestJson<MapDataPayload>(
      `/projects/${projectId}/maps/${mapId}/data${versionId ? `?version_id=${encodeURIComponent(versionId)}` : ''}`
    ),

  applyMapMath: (
    projectId: string,
    mapId: string,
    operation: MathOpType,
    value: number,
    cells: [number, number][],
    syncDuplicates: boolean
  ) =>
    requestJson<MapDataPayload>(`/projects/${projectId}/maps/${mapId}/math`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operation,
        value,
        cells,
        sync_duplicates: syncDuplicates,
      }),
    }),

  updateMapData: (
    projectId: string,
    mapId: string,
    physMatrix: number[][],
    syncDuplicates: boolean
  ) =>
    requestJson<MapDataPayload>(`/projects/${projectId}/maps/${mapId}/data`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phys_matrix: physMatrix,
        sync_duplicates: syncDuplicates,
      }),
    }),

  getChecksums: (projectId: string) =>
    requestJson<ChecksumBlockResult[]>(`/projects/${projectId}/checksums`),

  fixChecksums: (projectId: string) =>
    requestJson<ChecksumBlockResult[]>(`/projects/${projectId}/checksums/fix`, {
      method: 'POST',
    }),

  addCustomChecksum: (
    projectId: string,
    payload: {
      name: string;
      algorithm: 'sum8' | 'sum16' | 'sum32' | 'xor16' | 'crc16' | 'crc32';
      byte_order: ByteOrder;
      start_address: number;
      end_address: number;
      checksum_address: number;
      complement: 'none' | 'ones' | 'twos';
    }
  ) =>
    requestJson<ChecksumBlockResult[]>(`/projects/${projectId}/checksums/custom`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  deleteCustomChecksum: (projectId: string, csId: string) =>
    requestJson<ChecksumBlockResult[]>(`/projects/${projectId}/checksums/custom/${csId}`, {
      method: 'DELETE',
    }),

  getExportUrl: (projectId: string, fmt: 'bin' | 'hex' | 's19', autoFixChecksums = true) =>
    `${API_BASE}/projects/${projectId}/export?fmt=${fmt}&auto_fix_checksums=${autoFixChecksums}`,

  getExportDefsUrl: (
    projectId: string,
    fmt: 'kp' | 'csv' | 'xdf' | 'json',
    opts?: {
      scope?: 'all' | 'modified' | 'selected';
      selectedIds?: string[];
      include1d?: boolean;
      include2d?: boolean;
      include3d?: boolean;
      csvCols?: string[];
    }
  ) => {
    const params = new URLSearchParams({ fmt });
    if (opts?.scope) params.set('scope', opts.scope);
    if (opts?.selectedIds && opts.selectedIds.length > 0) {
      params.set('selected_ids', opts.selectedIds.join(','));
    }
    if (opts?.include1d !== undefined) params.set('include_1d', String(opts.include1d));
    if (opts?.include2d !== undefined) params.set('include_2d', String(opts.include2d));
    if (opts?.include3d !== undefined) params.set('include_3d', String(opts.include3d));
    if (opts?.csvCols && opts.csvCols.length > 0) params.set('csv_cols', opts.csvCols.join(','));
    return `${API_BASE}/projects/${projectId}/export-definitions?${params.toString()}`;
  },

  getProjectsExportUrl: (fmt: 'csv' | 'json') =>
    `${API_BASE}/projects-export?fmt=${fmt}`,

  getPlugins: () => requestJson<OlsPluginInfo[]>('/plugins'),

  listScripts: (projectId: string) =>
    requestJson<ScriptApplicability[]>(`/projects/${projectId}/scripts`),

  getScriptCandidates: (projectId: string) =>
    requestJson<ScriptCandidatesResponse>(`/projects/${projectId}/scripts/candidates`),

  createScript: (
    projectId: string,
    payload: {
      name: string;
      description?: string;
      selected_area_ranges?: [number, number][];
      selected_map_ids?: string[];
      transfer_mode?: ScriptTransferMode;
      allow_mode_override?: boolean;
      transfer_map_structure?: boolean;
      require_sw_match?: boolean;
      require_size_match?: boolean;
      max_offset_shift?: number;
      value_tolerance_pct?: number;
    }
  ) =>
    requestJson<{ id: string; name: string }>(`/projects/${projectId}/scripts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  importScriptFile: async (projectId: string, file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return requestJson<{ id: string; name: string }>(`/projects/${projectId}/scripts/import`, {
      method: 'POST',
      body: fd,
    });
  },

  getScriptDownloadUrl: (scriptId: string) => `${API_BASE}/scripts/${scriptId}/download`,

  deleteScript: (scriptId: string) =>
    requestJson<{ deleted: boolean }>(`/scripts/${scriptId}`, { method: 'DELETE' }),

  executeScript: (
    projectId: string,
    scriptId: string,
    newVersionName = '',
    modeOverride?: ScriptTransferMode
  ) =>
    requestJson<{
      script_id: string;
      script_name: string;
      version_id: string;
      version_name: string;
      patched_areas: number;
      patched_bytes: number;
      detected_shift: number;
      transferred_maps: number;
    }>(`/projects/${projectId}/scripts/${scriptId}/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        new_version_name: newVersionName,
        mode_override: modeOverride ?? null,
      }),
    }),

  translateDamosDeRu: (projectId: string) =>
    requestJson<{ translated_maps: number; total_maps: number }>(
      `/projects/${projectId}/translate-damos`,
      { method: 'POST' }
    ),

  getDataAreas: (projectId: string) =>
    requestJson<DataAreaBlock[]>(`/projects/${projectId}/data-areas`),

  getFunktionsrahmen: () => requestJson<FunktionsrahmenItem[]>('/funktionsrahmen'),

  getDtcTable: (projectId: string) =>
    requestJson<DtcTableScanResult>(`/projects/${projectId}/dtc-table`),

  modifyDtcTable: (
    projectId: string,
    codes: string[],
    enable: boolean,
    createTreeMaps = false
  ) =>
    requestJson<DtcTableScanResult>(`/projects/${projectId}/dtc-off`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codes, enable, create_tree_maps: createTreeMaps }),
    }),

  scanParallelMaps: (projectId: string, mapId: string) =>
    requestJson<ParallelMapCandidate[]>(`/projects/${projectId}/maps/${mapId}/parallel-scan`, {
      method: 'POST',
    }),

  linkParallelMaps: (
    projectId: string,
    mapId: string,
    addresses: number[],
    spawnSeparateMaps = false
  ) =>
    requestJson<MapDefinition[]>(`/projects/${projectId}/maps/${mapId}/parallel-link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ addresses, spawn_separate_maps: spawnSeparateMaps }),
    }),

  scanPercentMaps: (projectId: string) =>
    requestJson<PercentMapCandidate[]>(`/projects/${projectId}/scan-percent-maps`, {
      method: 'POST',
    }),

  getProtection: (projectId: string) =>
    requestJson<FileProtectionStatus>(`/projects/${projectId}/protection`),

  setProtection: (projectId: string, enableNoread: boolean, watermark: string) =>
    requestJson<FileProtectionStatus>(`/projects/${projectId}/protection`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enable_noread: enableNoread, watermark }),
    }),

  transferMappack: (
    projectId: string,
    donorProjectId: string,
    autoOffset = true,
    manualOffset = 0
  ) =>
    requestJson<{
      applied_offset: number;
      confidence: number;
      transferred_maps: number;
      total_maps: number;
    }>(`/projects/${projectId}/transfer-mappack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        donor_project_id: donorProjectId,
        auto_offset: autoOffset,
        manual_offset: manualOffset,
      }),
    }),

  getMapStats: (projectId: string, mapId: string) =>
    requestJson<MapStatsResponse>(`/projects/${projectId}/maps/${mapId}/stats`),

  exportMapCsv: (projectId: string, mapId: string, mode: 'phys' | 'raw' = 'phys') =>
    `${API_BASE}/projects/${projectId}/maps/${mapId}/export?mode=${mode}`,

  listChecksumPresets: () =>
    requestJson<ChecksumPreset[]>('/checksum-presets'),

  applyChecksumPreset: (projectId: string, presetId: string) =>
    requestJson<{
      applied: {
        preset_id: string;
        preset_name: string;
        algorithm: string;
        start_address: string;
        end_address: string;
        checksum_address: string;
        byte_order: string;
        applied: boolean;
      };
      checksum_results: ChecksumBlockResult[];
    }>(`/projects/${projectId}/checksums/preset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ preset_id: presetId }).toString(),
    }),

  batchMapMath: (
    projectId: string,
    op: MathOpType,
    value: number,
    cells: [number, number][],
    syncDuplicates: boolean,
    targets: { map_id: string; cells?: [number, number][] | null; value?: number | null }[]
  ) =>
    requestJson<BatchMathResult[]>(`/projects/${projectId}/maps/batch-math`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operation: op,
        value,
        cells,
        sync_duplicates: syncDuplicates,
        targets,
      }),
    }),

  copyMapValues: (projectId: string, req: MapCopyValuesRequest) =>
    requestJson<MapDataPayload>(`/projects/${projectId}/maps/copy-values`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    }),
};
