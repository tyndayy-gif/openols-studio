import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, dataTypeByteSize, readValueAt } from '../api';
import type {
  ByteOrder,
  ComparePatchMode,
  CompareSummaryResponse,
  DataType,
  DetailedDiffZone,
  MapDefinition,
  ProjectSummary,
} from '../types';

interface DualCompareWorkspaceProps {
  activeProject: ProjectSummary;
  allProjects: ProjectSummary[];
  currentOffset: number;
  onChangeOffset: (offset: number) => void;
  dataType: DataType;
  byteOrder: ByteOrder;
  maps: MapDefinition[];
  onSelectMap: (map: MapDefinition) => void;
  onCreatedMap: (map: MapDefinition) => void;
  onMutated: () => Promise<void> | void;
  onReloadProject: () => Promise<void> | void;
  refreshTrigger: number;
}

const COMPARE_ROWS = 22;

function parseSignedOffset(raw: string): number {
  const s = raw.trim();
  if (!s) return 0;
  const neg = s.startsWith('-');
  const clean = s.replace(/^[+-]/, '').trim();
  const val = clean.toLowerCase().startsWith('0x')
    ? parseInt(clean.slice(2), 16)
    : /^[0-9a-f]+$/i.test(clean) && /[a-f]/i.test(clean)
    ? parseInt(clean, 16)
    : parseInt(clean, 10);
  if (Number.isNaN(val)) return 0;
  return neg ? -val : val;
}

export const DualCompareWorkspace: React.FC<DualCompareWorkspaceProps> = ({
  activeProject,
  allProjects,
  currentOffset,
  onChangeOffset,
  dataType,
  byteOrder,
  maps,
  onSelectMap,
  onCreatedMap,
  onMutated,
  onReloadProject,
  refreshTrigger,
}) => {
  const donorUploadRef = useRef<HTMLInputElement | null>(null);
  const scopeCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Target B encoding: `${projId}::${versionId}`
  const defaultTargetB = useMemo(() => {
    const otherVer =
      activeProject.versions.find((v) => v.id === 'ori' && activeProject.active_version_id !== 'ori') ||
      activeProject.versions.find((v) => v.id !== activeProject.active_version_id) ||
      activeProject.versions[0];
    return `${activeProject.id}::${otherVer?.id || 'ori'}`;
  }, [activeProject]);

  const [targetB, setTargetB] = useState<string>(defaultTargetB);
  const [offsetInput, setOffsetInput] = useState<string>('0x0');
  const [compareOffset, setCompareOffset] = useState<number>(0);

  const [colsCount, setColsCount] = useState<number>(8);
  const [displayHex, setDisplayHex] = useState<boolean>(false);
  const [zoneSearch, setZoneSearch] = useState<string>('');
  const [onlyUnmappedZones, setOnlyUnmappedZones] = useState<boolean>(false);

  const [summary, setSummary] = useState<CompareSummaryResponse | null>(null);
  const [slice, setSlice] = useState<{
    offset: number;
    active: Uint8Array;
    compare: Uint8Array;
  } | null>(null);

  const [selStartAddr, setSelStartAddr] = useState<number | null>(null);
  const [selEndAddr, setSelEndAddr] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const [editingAddr, setEditingAddr] = useState<number | null>(null);
  const [editText, setEditText] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  const [hoverReadout, setHoverReadout] = useState<{
    addr: number;
    valA: number;
    valB: number | null;
    diff: number;
    pct: number;
  } | null>(null);
  const [transferModalOpen, setTransferModalOpen] = useState<boolean>(false);
  const [activeZoneIdx, setActiveZoneIdx] = useState<number>(-1);
  const [transferMode, setTransferMode] = useState<
    'copy_b_to_a' | 'delta_b_minus_ori' | 'percent_b_vs_ori' | 'restore_ori' | 'structure_only'
  >('copy_b_to_a');
  const [alsoTransferMaps, setAlsoTransferMaps] = useState<boolean>(false);

  useEffect(() => {
    const [bProjId, bVerId] = targetB.split('::');
    const projExists = allProjects.some(
      (p) => p.id === bProjId && p.versions.some((v) => v.id === bVerId)
    );
    if (!projExists) {
      setTargetB(defaultTargetB);
    }
  }, [allProjects, defaultTargetB, targetB]);

  const parsedB = useMemo(() => {
    const [projId, verId] = targetB.split('::');
    return {
      compareProjectId: projId === activeProject.id ? null : projId,
      compareVersionId: verId || 'ori',
      rawProjectId: projId || activeProject.id,
    };
  }, [targetB, activeProject.id]);

  const elemSize = dataTypeByteSize(dataType);
  const rowByteStride = colsCount * elemSize;
  const pageBytes = COMPARE_ROWS * rowByteStride;
  const totalSize = activeProject.ecu_info.file_size;

  // Fetch full difference zone summary
  useEffect(() => {
    let cancelled = false;
    api
      .getCompareSummary(
        activeProject.id,
        parsedB.compareVersionId,
        parsedB.compareProjectId,
        compareOffset,
        dataType,
        byteOrder
      )
      .then((res) => {
        if (!cancelled) setSummary(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [
    activeProject.id,
    activeProject.active_version_id,
    parsedB.compareProjectId,
    parsedB.compareVersionId,
    compareOffset,
    dataType,
    byteOrder,
    refreshTrigger,
  ]);

  // Fetch synchronized binary slice for Window A & Window B
  useEffect(() => {
    let cancelled = false;
    const safeOffset = Math.max(0, Math.min(Math.max(0, totalSize - elemSize), currentOffset));
    api
      .getBinarySlice(
        activeProject.id,
        safeOffset,
        Math.max(512, pageBytes + 64),
        parsedB.compareVersionId,
        parsedB.compareProjectId,
        compareOffset
      )
      .then((res) => {
        if (!cancelled) {
          setSlice({
            offset: res.offset,
            active: res.activeBytes,
            compare: res.compareBytes,
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [
    activeProject.id,
    activeProject.active_version_id,
    currentOffset,
    pageBytes,
    totalSize,
    elemSize,
    parsedB.compareProjectId,
    parsedB.compareVersionId,
    compareOffset,
    refreshTrigger,
  ]);

  // Draw synchronized dual waveform strip at bottom of compare view
  useEffect(() => {
    const canvas = scopeCanvasRef.current;
    if (!canvas || !slice) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(300, canvas.clientWidth || 640);
    const h = Math.max(84, canvas.clientHeight || 96);
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#070b12';
    ctx.fillRect(0, 0, w, h);

    const nSamples = Math.floor(Math.min(slice.active.length, pageBytes) / elemSize);
    if (nSamples < 2) return;

    const valsA = new Float64Array(nSamples);
    const valsB = new Float64Array(nSamples);
    let vMin = Infinity;
    let vMax = -Infinity;
    for (let i = 0; i < nSamples; i++) {
      const va = readValueAt(slice.active, i * elemSize, dataType, byteOrder) ?? 0;
      const vb = readValueAt(slice.compare, i * elemSize, dataType, byteOrder) ?? va;
      const sa = Number.isFinite(va) ? va : 0;
      const sb = Number.isFinite(vb) ? vb : 0;
      valsA[i] = sa;
      valsB[i] = sb;
      if (sa < vMin) vMin = sa;
      if (sb < vMin) vMin = sb;
      if (sa > vMax) vMax = sa;
      if (sb > vMax) vMax = sb;
    }
    const vSpan = Math.max(1, vMax - vMin);
    const padY = 10;
    const plotH = h - padY * 2;

    // Trace B (Cyan/Green reference)
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    for (let i = 0; i < nSamples; i++) {
      const x = (i / (nSamples - 1)) * w;
      const y = h - padY - ((valsB[i] - vMin) / vSpan) * plotH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Trace A (Amber working version)
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let i = 0; i < nSamples; i++) {
      const x = (i / (nSamples - 1)) * w;
      const y = h - padY - ((valsA[i] - vMin) / vSpan) * plotH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Red bottom diff markers
    ctx.fillStyle = '#ef4444';
    for (let i = 0; i < nSamples; i++) {
      if (Math.abs(valsA[i] - valsB[i]) > 1e-6) {
        const x = (i / (nSamples - 1)) * w;
        ctx.fillRect(x - 1, h - 4, 2.5, 4);
      }
    }
  }, [slice, pageBytes, elemSize, dataType, byteOrder]);

  const filteredZones = useMemo(() => {
    if (!summary) return [];
    const q = zoneSearch.trim().toLowerCase();
    return summary.zones.filter((z) => {
      if (onlyUnmappedZones && z.map_id !== null) return false;
      if (!q) return true;
      return (
        z.map_name.toLowerCase().includes(q) ||
        z.map_category.toLowerCase().includes(q) ||
        z.start.toString(16).toLowerCase().includes(q.replace(/^0x/, ''))
      );
    });
  }, [summary, zoneSearch, onlyUnmappedZones]);

  const selectionRange = useMemo(() => {
    if (selStartAddr === null || selEndAddr === null) return null;
    const start = Math.min(selStartAddr, selEndAddr);
    const end = Math.max(selStartAddr, selEndAddr) + elemSize;
    const count = Math.max(1, Math.floor((end - start) / elemSize));
    return { start, end, count };
  }, [selStartAddr, selEndAddr, elemSize]);

  const ensureEditable = async (): Promise<boolean> => {
    if (activeProject.active_version_id !== 'ori') return true;
    const working = activeProject.versions.find((v) => v.id !== 'ori');
    if (!working) {
      alert('Сначала создайте рабочую версию прошивки (ORI защищена от записи).');
      return false;
    }
    if (
      window.confirm(
        `Окно A сейчас указывает на эталон ORI. Переключить Окно A на рабочую версию «${working.name}» для внесения исправлений?`
      )
    ) {
      await api.switchVersion(activeProject.id, working.id);
      await onReloadProject();
      return true;
    }
    return false;
  };

  const executePatch = async (startAddr: number, endAddr: number, mode: ComparePatchMode) => {
    if (!(await ensureEditable())) return;
    setBusy(true);
    try {
      await api.applyComparePatch(activeProject.id, {
        compare_project_id: parsedB.compareProjectId,
        compare_version_id: parsedB.compareVersionId,
        compare_offset: compareOffset,
        start_address: startAddr,
        end_address: endAddr,
        mode,
        data_type: dataType,
        byte_order: byteOrder,
      });
      await onMutated();
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUploadSecondFirmware = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setBusy(true);
    try {
      const ver = await api.createVersion(
        activeProject.id,
        `Compare: ${f.name}`,
        'Загружена для двухпанельного сравнения прошивок',
        'ori',
        f
      );
      // Switch Window A back to previous working version so uploaded file opens in Window B!
      const prevWorking =
        activeProject.versions.find((v) => v.id === activeProject.active_version_id && v.id !== 'ori') ||
        activeProject.versions.find((v) => v.id !== 'ori' && v.id !== ver.id) ||
        activeProject.versions[0];
      if (prevWorking && prevWorking.id !== ver.id) {
        await api.switchVersion(activeProject.id, prevWorking.id);
      }
      await onReloadProject();
      setTargetB(`${activeProject.id}::${ver.id}`);
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateMapFromZone = async (startAddr: number, byteLen: number) => {
    const totalElems = Math.max(1, Math.floor(byteLen / elemSize));
    const cols = totalElems >= 16 ? Math.min(16, colsCount) : totalElems;
    const rows = Math.max(1, Math.floor(totalElems / cols));
    setBusy(true);
    try {
      const created = await api.createMapFromSelection(activeProject.id, {
        name: `Diff Map @ 0x${startAddr.toString(16).toUpperCase()}`,
        category: 'Compare Discovered Maps',
        unit: '',
        address: startAddr,
        rows,
        cols,
        data_type: dataType,
        byte_order: byteOrder,
        factor: 1.0,
        offset: 0.0,
        precision: 1,
      });
      onCreatedMap(created);
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const submitCellEditA = async () => {
    if (editingAddr === null) return;
    const targetAddr = editingAddr;
    setEditingAddr(null);
    if (!(await ensureEditable())) return;
    const num = displayHex && dataType !== 'f32' ? parseInt(editText, 16) : parseFloat(editText);
    if (Number.isNaN(num)) return;
    try {
      await api.writeDirectValues(activeProject.id, targetAddr, dataType, byteOrder, [num]);
      await onMutated();
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    }
  };

  const formatVal = (val: number): string => {
    if (dataType === 'f32') return Number.isFinite(val) ? val.toFixed(2) : '0.00';
    if (displayHex) {
      const unsigned = val < 0 ? (val >>> 0) & ((elemSize === 1 ? 0xff : elemSize === 2 ? 0xffff : 0xffffffff)) : Math.round(val);
      return unsigned.toString(16).toUpperCase().padStart(elemSize * 2, '0');
    }
    return String(Math.round(val)).padStart(elemSize === 1 ? 3 : 5, ' ');
  };

  const findMapForAddr = (addr: number): MapDefinition | undefined =>
    maps.find((m) => {
      const sz = m.rows * m.cols * dataTypeByteSize(m.data_type);
      return addr >= m.address && addr < m.address + sz;
    });

  const jumpZone = (z: DetailedDiffZone, explicitIdx?: number) => {
    const idx = explicitIdx !== undefined ? explicitIdx : filteredZones.findIndex((fz) => fz.index === z.index);
    if (idx >= 0) setActiveZoneIdx(idx);
    const aligned = Math.floor(z.start / elemSize) * elemSize;
    onChangeOffset(Math.max(0, aligned - rowByteStride));
    setSelStartAddr(aligned);
    setSelEndAddr(Math.max(aligned, z.end - elemSize));
  };

  const activeVerName =
    activeProject.versions.find((v) => v.id === activeProject.active_version_id)?.name ||
    activeProject.active_version_id;

  return (
    <div className="dual-compare-root" onMouseUp={() => setIsDragging(false)}>
      <input
        ref={donorUploadRef}
        type="file"
        accept=".bin,.ori,.mod,.hex,.ihx,.s19,.srec"
        style={{ display: 'none' }}
        onChange={handleUploadSecondFirmware}
      />

      {/* Top WinOLS Connect-Windows Toolbar */}
      <div className="dual-toolbar">
        <div className="dual-file-selectors">
          <div className="window-pill win-a">
            <span className="win-tag">ОКНО A (РАБОЧАЯ)</span>
            <strong>{activeVerName}</strong>
            {activeProject.active_version_id === 'ori' && (
              <span className="pill-invalid" style={{ marginLeft: 4 }}>
                Read-Only ORI
              </span>
            )}
          </div>

          <span style={{ color: 'var(--text-muted)', fontWeight: 700 }}>‖</span>

          <div className="window-pill win-b">
            <span className="win-tag">ОКНО B (ДОНОР / СТОК)</span>
            <select
              className="select-ctrl"
              style={{ maxWidth: 290, fontWeight: 600 }}
              value={targetB}
              onChange={(e) => setTargetB(e.target.value)}
            >
              {allProjects.map((proj) => (
                <optgroup
                  key={proj.id}
                  label={proj.id === activeProject.id ? `Текущий проект: ${proj.name}` : `Проект: ${proj.name}`}
                >
                  {proj.versions.map((ver) => (
                    <option key={`${proj.id}::${ver.id}`} value={`${proj.id}::${ver.id}`}>
                      {ver.name} {ver.id !== 'ori' ? `(Δ ${ver.modified_bytes_count} B)` : ''}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>

            <button
              className="btn-mini active"
              disabled={busy}
              onClick={() => donorUploadRef.current?.click()}
              title="Открыть внешний файл второй прошивки (.bin / .mod / .ori / .hex / .s19) прямо в Окне B"
            >
              📂 Открыть 2-ю прошивку...
            </button>
          </div>
        </div>

        <div className="dual-actions-row">
          <div className="toolbar-group">
            <span className="tool-lbl">Сдвиг B:</span>
            <button
              className="btn-mini"
              onClick={() => {
                const next = compareOffset - elemSize;
                setCompareOffset(next);
                setOffsetInput((next >= 0 ? '+0x' : '-0x') + Math.abs(next).toString(16).toUpperCase());
              }}
            >
              −{elemSize}B
            </button>
            <input
              className="input-compact"
              style={{ width: 76, textAlign: 'center' }}
              value={offsetInput}
              onChange={(e) => setOffsetInput(e.target.value)}
              onBlur={() => setCompareOffset(parseSignedOffset(offsetInput))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') setCompareOffset(parseSignedOffset(offsetInput));
              }}
              title="Смещение выравнивания адреса второй прошивки (например +0x1000 или -0x800)"
            />
            <button
              className="btn-mini"
              onClick={() => {
                const next = compareOffset + elemSize;
                setCompareOffset(next);
                setOffsetInput((next >= 0 ? '+0x' : '-0x') + Math.abs(next).toString(16).toUpperCase());
              }}
            >
              +{elemSize}B
            </button>
          </div>

          <div className="toolbar-group">
            <button
              className={`btn-mini ${!displayHex ? 'active' : ''}`}
              onClick={() => setDisplayHex(false)}
            >
              DEC
            </button>
            <button
              className={`btn-mini ${displayHex ? 'active' : ''}`}
              onClick={() => setDisplayHex(true)}
            >
              HEX
            </button>
            {[8, 12, 16].map((c) => (
              <button
                key={c}
                className={`btn-mini ${colsCount === c ? 'active' : ''}`}
                onClick={() => setColsCount(c)}
              >
                {c} col
              </button>
            ))}
          </div>

          <div className="toolbar-group">
            <span className="tool-lbl">
              Отличия{filteredZones.length > 0 ? ` (${activeZoneIdx >= 0 ? `${Math.min(activeZoneIdx + 1, filteredZones.length)}/` : ''}${filteredZones.length})` : ''}:
            </span>
            <button
              className="btn-mini"
              disabled={!filteredZones.length}
              onClick={() => filteredZones[0] && jumpZone(filteredZones[0], 0)}
              title="Первое отличие («)"
            >
              «
            </button>
            <button
              className="btn-mini"
              disabled={!filteredZones.length}
              onClick={() => {
                const len = filteredZones.length;
                if (!len) return;
                const nextIdx = activeZoneIdx > 0 ? activeZoneIdx - 1 : len - 1;
                jumpZone(filteredZones[nextIdx], nextIdx);
              }}
              title="Предыдущее отличие (‹)"
            >
              ‹
            </button>
            <button
              className="btn-mini"
              disabled={!filteredZones.length}
              onClick={() => {
                const len = filteredZones.length;
                if (!len) return;
                const nextIdx = activeZoneIdx >= 0 && activeZoneIdx < len - 1 ? activeZoneIdx + 1 : 0;
                jumpZone(filteredZones[nextIdx], nextIdx);
              }}
              title="Следующее отличие (›)"
            >
              ›
            </button>
            <button
              className="btn-mini"
              disabled={!filteredZones.length}
              onClick={() => {
                const lastIdx = filteredZones.length - 1;
                if (lastIdx >= 0) jumpZone(filteredZones[lastIdx], lastIdx);
              }}
              title="Последнее отличие (»)"
            >
              »
            </button>
          </div>

          {selectionRange && (
            <div className="toolbar-group">
              <button
                className="btn-accent-mini"
                disabled={busy}
                onClick={() => setTransferModalOpen(true)}
                title="Диалог переноса изменений WinOLS (Transfer changes: абсолют / разница / процент / структура карт)"
              >
                ⇄ Перенести ({selectionRange.count} яч.)...
              </button>
              <button
                className="btn-mini"
                disabled={busy}
                onClick={() => void executePatch(selectionRange.start, selectionRange.end, 'copy_b_to_a')}
                title="Быстро скопировать выделенные значения из Окна B в Окно A"
              >
                ← B→A
              </button>
              <button
                className="btn-mini"
                disabled={busy}
                onClick={() =>
                  void executePatch(selectionRange.start, selectionRange.end, 'delta_b_minus_ori')
                }
                title="Прибавить разницу (B − ORI_B) к текущей прошивке A"
              >
                +Δ
              </button>
              <button
                className="btn-mini"
                disabled={busy}
                onClick={() => void executePatch(selectionRange.start, selectionRange.end, 'restore_ori')}
                title="Откатить выделенный участок в Окне A к эталонному стоку ORI"
              >
                ↺ ORI
              </button>
              <button
                className="btn-mini"
                disabled={busy}
                onClick={() =>
                  void handleCreateMapFromZone(
                    selectionRange.start,
                    selectionRange.end - selectionRange.start
                  )
                }
              >
                + Карта [K]
              </button>
            </div>
          )}
        </div>

        {/* Full-Firmware Visual Difference Overview Strip (WinOLS 2D Diff Bar) */}
        <div
          style={{
            position: 'relative',
            height: 16,
            background: '#090e18',
            border: '1px solid #1e293b',
            borderRadius: 4,
            cursor: 'pointer',
            overflow: 'hidden',
            marginTop: 4,
          }}
          title="Визуальная карта отличий по всей прошивке (красные полосы = зоны отличий A ≠ B, синяя рамка = текущее окно). Клик — перейти."
          onClick={(ev) => {
            const rect = ev.currentTarget.getBoundingClientRect();
            const frac = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
            const addr = Math.floor((frac * totalSize) / elemSize) * elemSize;
            onChangeOffset(Math.max(0, Math.min(Math.max(0, totalSize - rowByteStride), addr)));
          }}
        >
          {(summary?.zones ?? []).map((z) => {
            const leftPct = (z.start / Math.max(1, totalSize)) * 100;
            const widthPct = Math.max(0.45, ((z.end - z.start) / Math.max(1, totalSize)) * 100);
            return (
              <div
                key={z.index}
                style={{
                  position: 'absolute',
                  left: `${leftPct}%`,
                  width: `${widthPct}%`,
                  top: 1,
                  bottom: 1,
                  background: z.map_id ? '#f59e0b' : '#ef4444',
                  opacity: 0.9,
                }}
              />
            );
          })}
          <div
            style={{
              position: 'absolute',
              left: `${(currentOffset / Math.max(1, totalSize)) * 100}%`,
              width: `${Math.max(1.2, (pageBytes / Math.max(1, totalSize)) * 100)}%`,
              top: 0,
              bottom: 0,
              border: '1.5px solid #38bdf8',
              background: 'rgba(56, 189, 248, 0.16)',
              pointerEvents: 'none',
            }}
          />
        </div>
      </div>

      {/* Main Split: Left Diff Zones List + Right Synchronized Dual Dump & Waveform */}
      <div className="dual-body-split">
        <aside className="diff-zones-dock">
          <div className="dock-header">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>Зоны отличий A ≠ B ({filteredZones.length})</strong>
              <span className="mono-badge">{summary?.changed_bytes ?? 0} байт</span>
            </div>
            <input
              className="input-ctrl"
              placeholder="Фильтр по адресу или карте..."
              value={zoneSearch}
              onChange={(e) => setZoneSearch(e.target.value)}
            />
            <label className="unmapped-filter">
              <input
                type="checkbox"
                checked={onlyUnmappedZones}
                onChange={(e) => setOnlyUnmappedZones(e.target.checked)}
              />
              <span>Показать только вне известных карт (скрытый тюн / свитчи)</span>
            </label>
          </div>

          <div className="diff-zones-list">
            {filteredZones.length === 0 ? (
              <div className="empty-sidebar-hint">
                {summary?.zones_count === 0
                  ? 'Прошивки в Окне A и Окне B полностью идентичны (0 отличий).'
                  : 'Нет зон отличий по выбранному фильтру.'}
              </div>
            ) : (
              filteredZones.map((z) => {
                const isSelectedZone =
                  selStartAddr !== null && z.start <= selStartAddr && selStartAddr <= z.end;
                return (
                  <div
                    key={z.index}
                    className={`diff-zone-card ${isSelectedZone ? 'active' : ''}`}
                    onClick={() => jumpZone(z)}
                  >
                    <div className="dz-top">
                      <span className="mono dz-addr">
                        #{z.index} • 0x{z.start.toString(16).toUpperCase().padStart(5, '0')}
                      </span>
                      <span className="map-meta-tag">
                        {z.length} B • max Δ {z.max_abs_delta}
                      </span>
                    </div>
                    <div className="dz-map">
                      {z.map_name ? (
                        <span
                          className="dz-map-known"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            const hit = maps.find((m) => m.id === z.map_id);
                            if (hit) onSelectMap(hit);
                          }}
                          title="Клик — открыть эту карту в 3D-редакторе"
                        >
                          📊 {z.map_name}
                        </span>
                      ) : (
                        <span className="dz-map-unknown">⚠ Вне известных карт (свитч / маска / калибровка)</span>
                      )}
                    </div>
                    <div className="dz-actions" onClick={(ev) => ev.stopPropagation()}>
                      <button
                        className="btn-mini active"
                        disabled={busy}
                        onClick={() => void executePatch(z.start, z.end, 'copy_b_to_a')}
                        title="Скопировать эту зону целиком из Окна B в Окно A"
                      >
                        ← Взять из B
                      </button>
                      <button
                        className="btn-mini"
                        disabled={busy}
                        onClick={() => void executePatch(z.start, z.end, 'restore_ori')}
                        title="Исправить / вернуть эту зону к стоку ORI"
                      >
                        ↺ Сток ORI
                      </button>
                      {!z.map_id && (
                        <button
                          className="btn-mini"
                          disabled={busy}
                          onClick={() => void handleCreateMapFromZone(z.start, z.length)}
                          title="Создать пользовательскую карту по границам этой зоны"
                        >
                          +Карта
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        <div className="dual-panes-column">
          <div
            className="dual-hex-panes"
            onWheel={(e) => {
              const deltaRows = e.deltaY > 0 ? 3 : -3;
              const next = Math.max(
                0,
                Math.min(Math.max(0, totalSize - rowByteStride), currentOffset + deltaRows * rowByteStride)
              );
              onChangeOffset(next);
            }}
          >
            {/* LEFT PANE: WINDOW A */}
            <div className="single-hex-pane">
              <div className="pane-banner banner-a">
                <span>Окно A (Редактируемая): {activeVerName}</span>
                <span className="mono">Двойной клик — ручной ввод</span>
              </div>
              <div className="dual-table-scroll">
                <table className="hex-table compact">
                  <thead>
                    <tr>
                      <th className="addr-col">Адрес A</th>
                      {Array.from({ length: colsCount }).map((_, ci) => (
                        <th key={ci}>+{(ci * elemSize).toString(16).toUpperCase().padStart(2, '0')}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {slice &&
                      Array.from({ length: COMPARE_ROWS }).map((_, ri) => {
                        const rowRel = ri * rowByteStride;
                        const rowAddr = slice.offset + rowRel;
                        if (rowAddr >= totalSize) return null;
                        return (
                          <tr key={rowAddr}>
                            <td className="addr-col">
                              0x{rowAddr.toString(16).toUpperCase().padStart(6, '0')}
                            </td>
                            {Array.from({ length: colsCount }).map((_, ci) => {
                              const rel = rowRel + ci * elemSize;
                              const addr = slice.offset + rel;
                              const valA = readValueAt(slice.active, rel, dataType, byteOrder);
                              const valB = readValueAt(slice.compare, rel, dataType, byteOrder);
                              if (valA === null) return <td key={ci} className="hex-cell empty" />;
                              const diff = valB !== null ? valA - valB : 0;
                              const mapHit = findMapForAddr(addr);
                              const isSel =
                                selectionRange !== null &&
                                addr >= selectionRange.start &&
                                addr < selectionRange.end;

                              let cls = 'hex-cell';
                              if (mapHit) cls += ' in-map';
                              if (Math.abs(diff) > 1e-6) cls += diff > 0 ? ' diff-inc' : ' diff-dec';
                              if (isSel) cls += ' selected';

                              return (
                                <td
                                  key={ci}
                                  className={cls}
                                  title={
                                    `A @ 0x${addr.toString(16).toUpperCase()}: ${valA}` +
                                    (valB !== null ? ` | B: ${valB} (Δ ${diff > 0 ? '+' : ''}${diff})` : '') +
                                    (mapHit ? ` | ${mapHit.name}` : '')
                                  }
                                  onMouseDown={() => {
                                    setSelStartAddr(addr);
                                    setSelEndAddr(addr);
                                    setIsDragging(true);
                                  }}
                                  onMouseEnter={() => {
                                    if (isDragging) setSelEndAddr(addr);
                                    const pct =
                                      valB !== null && Math.abs(valB) > 1e-9
                                        ? ((valA - valB) / Math.abs(valB)) * 100
                                        : 0;
                                    setHoverReadout({ addr, valA, valB, diff, pct });
                                  }}
                                  onDoubleClick={() => {
                                    setEditingAddr(addr);
                                    setEditText(
                                      displayHex && dataType !== 'f32'
                                        ? Math.round(valA).toString(16).toUpperCase()
                                        : String(valA)
                                    );
                                  }}
                                >
                                  {editingAddr === addr ? (
                                    <input
                                      autoFocus
                                      className="cell-inline-input"
                                      value={editText}
                                      onChange={(e) => setEditText(e.target.value)}
                                      onBlur={submitCellEditA}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') void submitCellEditA();
                                        if (e.key === 'Escape') setEditingAddr(null);
                                      }}
                                    />
                                  ) : (
                                    formatVal(valA)
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* RIGHT PANE: WINDOW B */}
            <div className="single-hex-pane">
              <div className="pane-banner banner-b">
                <span>
                  Окно B (Донор / Сравнение) {compareOffset !== 0 ? `[Shift ${offsetInput}]` : ''}
                </span>
                <span className="mono">Двойной клик — перенести ячейку B → A</span>
              </div>
              <div className="dual-table-scroll">
                <table className="hex-table compact">
                  <thead>
                    <tr>
                      <th className="addr-col">Адрес B</th>
                      {Array.from({ length: colsCount }).map((_, ci) => (
                        <th key={ci}>+{(ci * elemSize).toString(16).toUpperCase().padStart(2, '0')}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {slice &&
                      Array.from({ length: COMPARE_ROWS }).map((_, ri) => {
                        const rowRel = ri * rowByteStride;
                        const rowAddrA = slice.offset + rowRel;
                        const rowAddrB = rowAddrA + compareOffset;
                        if (rowAddrA >= totalSize) return null;
                        return (
                          <tr key={rowAddrA}>
                            <td className="addr-col">
                              {rowAddrB >= 0
                                ? `0x${rowAddrB.toString(16).toUpperCase().padStart(6, '0')}`
                                : '—'}
                            </td>
                            {Array.from({ length: colsCount }).map((_, ci) => {
                              const rel = rowRel + ci * elemSize;
                              const addrA = slice.offset + rel;
                              const valA = readValueAt(slice.active, rel, dataType, byteOrder);
                              const valB = readValueAt(slice.compare, rel, dataType, byteOrder);
                              if (valB === null) return <td key={ci} className="hex-cell empty" />;
                              const diff = valA !== null ? valB - valA : 0;
                              const isSel =
                                selectionRange !== null &&
                                addrA >= selectionRange.start &&
                                addrA < selectionRange.end;

                              let cls = 'hex-cell';
                              if (Math.abs(diff) > 1e-6) cls += diff > 0 ? ' diff-inc' : ' diff-dec';
                              if (isSel) cls += ' selected';

                              return (
                                <td
                                  key={ci}
                                  className={cls}
                                  title={`Двойной клик — скопировать значение ${valB} из B в A @ 0x${addrA
                                    .toString(16)
                                    .toUpperCase()}`}
                                  onMouseDown={() => {
                                    setSelStartAddr(addrA);
                                    setSelEndAddr(addrA);
                                    setIsDragging(true);
                                  }}
                                  onMouseEnter={() => {
                                    if (isDragging) setSelEndAddr(addrA);
                                  }}
                                  onDoubleClick={() => {
                                    void executePatch(addrA, addrA + elemSize, 'copy_b_to_a');
                                  }}
                                >
                                  {formatVal(valB)}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            </div>

            <input
              type="range"
              min={0}
              max={Math.max(0, totalSize - pageBytes)}
              step={rowByteStride}
              value={Math.min(currentOffset, Math.max(0, totalSize - pageBytes))}
              onChange={(e) => onChangeOffset(Number(e.target.value))}
              className="hex-vscroll"
            />
          </div>

          {/* Synchronized Dual Waveform Strip */}
          <div className="dual-scope-strip">
            <div className="dual-scope-caption">
              <span className="badge-mod">― Оранжевый: Окно A (Рабочая)</span>
              <span style={{ color: '#38bdf8', fontWeight: 600 }}>― Голубой: Окно B (Донор/Сток)</span>
              <span style={{ color: '#f87171' }}>▮ Красные метки: расхождения байтов</span>
            </div>
            <canvas ref={scopeCanvasRef} className="dual-scope-canvas" />
          </div>
        </div>
      </div>
      {/* Live WinOLS Cursor Comparison Readout & Transfer Changes Dialog */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '4px 10px',
          background: '#0b1220',
          borderTop: '1px solid #1e293b',
          fontSize: 11.5,
          fontFamily: 'var(--font-mono)',
          color: '#cbd5e1',
        }}
      >
        <span>
          {hoverReadout ? (
            <>
              Курсор: <strong style={{ color: '#38bdf8' }}>0x{hoverReadout.addr.toString(16).toUpperCase().padStart(6, '0')}</strong>
              {' => '}A: <strong>{formatVal(hoverReadout.valA)}</strong>
              {hoverReadout.valB !== null && (
                <>
                  {' '}(B: <strong>{formatVal(hoverReadout.valB)}</strong>) {' => '}
                  <span style={{ color: Math.abs(hoverReadout.diff) > 1e-6 ? '#fbbf24' : '#4ade80' }}>
                    Δ {hoverReadout.diff > 0 ? '+' : ''}
                    {dataType === 'f32' ? hoverReadout.diff.toFixed(2) : Math.round(hoverReadout.diff)} (
                    {hoverReadout.pct > 0 ? '+' : ''}
                    {hoverReadout.pct.toFixed(2)}%)
                  </span>
                </>
              )}
            </>
          ) : (
            'Наведите курсор на ячейку для расчёта Δ и % между Окном A и Окном B'
          )}
        </span>
        <span>
          {selectionRange
            ? `Выбор: ${selectionRange.count} яч. (${selectionRange.end - selectionRange.start} B)`
            : `Зон отличий: ${summary?.zones_count ?? 0} (${summary?.changed_bytes ?? 0} B)`}
        </span>
      </div>

      {transferModalOpen && selectionRange && (
        <div className="modal-backdrop" onClick={() => setTransferModalOpen(false)}>
          <div className="modal-card" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header-row">
              <h3>Перенос изменений (WinOLS Transfer changes)</h3>
              <button className="btn-secondary" onClick={() => setTransferModalOpen(false)}>
                ✕
              </button>
            </div>
            <p className="muted-note">
              Область: <code>0x{selectionRange.start.toString(16).toUpperCase()}</code> –{' '}
              <code>0x{selectionRange.end.toString(16).toUpperCase()}</code> ({selectionRange.count} яч.)
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, margin: '8px 0 12px' }}>
              {(
                [
                  ['copy_b_to_a', 'Перенести все значения абсолютно (Copy B → A)'],
                  ['delta_b_minus_ori', 'Перенести изменения как разницу (A + (B − ORI))'],
                  ['percent_b_vs_ori', 'Перенести изменения в процентах (% B vs ORI)'],
                  ['restore_ori', 'Откатить выделенный участок к стоку ORI'],
                  ['structure_only', 'Не переносить значения (только структуру карт из проекта B)'],
                ] as const
              ).map(([mId, label]) => (
                <label key={mId} className="winols-chk">
                  <input
                    type="radio"
                    name="tr-mode"
                    checked={transferMode === mId}
                    onChange={() => setTransferMode(mId)}
                  />
                  <span>{label}</span>
                </label>
              ))}
              {parsedB.compareProjectId && (
                <label className="winols-chk" style={{ marginTop: 6, paddingTop: 6, borderTop: '1px solid #334155' }}>
                  <input
                    type="checkbox"
                    checked={alsoTransferMaps || transferMode === 'structure_only'}
                    disabled={transferMode === 'structure_only'}
                    onChange={(e) => setAlsoTransferMaps(e.target.checked)}
                  />
                  <span>Также перенести структуру карт (MapPack) со сдвигом {offsetInput}</span>
                </label>
              )}
            </div>
            <div className="modal-actions">
              <button type="button" className="btn-secondary" onClick={() => setTransferModalOpen(false)}>
                Отмена
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    if (transferMode !== 'structure_only') {
                      await executePatch(selectionRange.start, selectionRange.end, transferMode);
                    }
                    if ((alsoTransferMaps || transferMode === 'structure_only') && parsedB.compareProjectId) {
                      await api.transferMappack(activeProject.id, parsedB.compareProjectId, false, -compareOffset);
                      await onReloadProject();
                    }
                    setTransferModalOpen(false);
                  } catch (err) {
                    alert(err instanceof Error ? err.message : String(err));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                OK — Выполнить перенос
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

