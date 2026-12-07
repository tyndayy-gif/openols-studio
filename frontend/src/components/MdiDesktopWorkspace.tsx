import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, dataTypeByteSize, readValueAt } from '../api';
import type {
  ByteOrder,
  ComparePatchMode,
  CompareSummaryResponse,
  DataType,
  MapDataPayload,
  MapDefinition,
  MathOpType,
  ProjectSummary,
} from '../types';
import { Surface3D } from './Surface3D';

export type MdiSubView = 'text' | '2d' | '3d';
export type MdiWindowKind = 'hexdump' | 'map' | 'differences' | 'preview3d';

export interface MdiWindowState {
  id: string;
  kind: MdiWindowKind;
  title: string;
  projectId: string;
  versionId: string;
  mapId?: string;
  mapDefSnapshot?: MapDefinition;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  minimized: boolean;
  maximized: boolean;
  subView: MdiSubView;
  localOffset: number;
}

interface MdiDesktopWorkspaceProps {
  activeProject: ProjectSummary;
  allProjects: ProjectSummary[];
  maps: MapDefinition[];
  selectedMapId: string | null;
  cursorAddress: number;
  onChangeCursor: (addr: number) => void;
  dataType: DataType;
  byteOrder: ByteOrder;
  onChangeDataType: (dt: DataType) => void;
  onChangeByteOrder: (bo: ByteOrder) => void;
  onOpenMapInMdiRef: React.MutableRefObject<((map: MapDefinition) => void) | null>;
  onOpenHexInMdiRef: React.MutableRefObject<((projId: string, verId: string, title: string) => void) | null>;
  onEditMapProperties: (map: MapDefinition) => void;
  onCreatedMap: (map: MapDefinition) => void;
  onMutated: () => Promise<void> | void;
  onReloadProject: () => Promise<void> | void;
  refreshTrigger: number;
}

/* ============================================================================
 * Child 1: Map MDI Window Body (_map 2D, _cur 1D, _C Scalar + [Text | 2d | 3d])
 * ============================================================================ */
const MdiMapWindowBody: React.FC<{
  win: MdiWindowState;
  mapDef: MapDefinition;
  phosphorTheme: boolean;
  clipboardAddress: number | null;
  onEditProperties: (m: MapDefinition) => void;
  onOpenVersionCopy?: (m: MapDefinition, versionId: string) => void;
  onQuickUpdateDef: (updated: MapDefinition) => Promise<void>;
  onJumpHex: (addr: number) => void;
  onMutated: () => Promise<void> | void;
  refreshTrigger: number;
}> = ({
  win,
  mapDef,
  phosphorTheme,
  clipboardAddress,
  onEditProperties,
  onOpenVersionCopy,
  onQuickUpdateDef,
  onJumpHex,
  onMutated,
  refreshTrigger,
}) => {
  const [payload, setPayload] = useState<MapDataPayload | null>(null);
  const [dispMode, setDispMode] = useState<'phys' | 'raw' | 'delta' | 'percent' | 'org' | 'org_mod'>('phys');
  const [mathVal, setMathVal] = useState<string>('5');
  const [syncDups, setSyncDups] = useState<boolean>(true);
  const [selAnchor, setSelAnchor] = useState<[number, number]>([0, 0]);
  const [selFocus, setSelFocus] = useState<[number, number]>([0, 0]);
  const [dragging, setDragging] = useState<boolean>(false);
  const [editingCell, setEditingCell] = useState<[number, number] | null>(null);
  const [editVal, setEditVal] = useState<string>('');
  const [mathBusy, setMathBusy] = useState<boolean>(false);
  const initialValuesRef = useRef<{ key: string; matrix: number[][] } | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const mapScrollRef = useRef<HTMLDivElement | null>(null);
  const dragPtrRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const initialShapeRef = useRef<{
    mapId: string;
    cols: number;
    rows: number;
    dimensions: 1 | 2 | 3;
    layout: MapDefinition['layout'];
  }>({
    mapId: mapDef.id,
    cols: mapDef.cols,
    rows: mapDef.rows,
    dimensions: mapDef.dimensions,
    layout: mapDef.layout,
  });

  if (initialShapeRef.current.mapId !== mapDef.id) {
    initialShapeRef.current = {
      mapId: mapDef.id,
      cols: mapDef.cols,
      rows: mapDef.rows,
      dimensions: mapDef.dimensions,
      layout: mapDef.layout,
    };
  }

  // Global mouseup + smooth edge auto-scroll when dragging selection in large maps
  useEffect(() => {
    if (!dragging) return;
    const onWinUp = () => setDragging(false);
    const onWinMove = (ev: MouseEvent) => {
      dragPtrRef.current = { x: ev.clientX, y: ev.clientY };
    };
    window.addEventListener('mouseup', onWinUp);
    window.addEventListener('mousemove', onWinMove);

    const timer = window.setInterval(() => {
      const boxEl = mapScrollRef.current;
      if (!boxEl) return;
      const rect = boxEl.getBoundingClientRect();
      const { x, y } = dragPtrRef.current;
      let dy = 0;
      let dx = 0;
      if (y > rect.bottom - 24) dy = y > rect.bottom + 20 ? 36 : 16;
      else if (y < rect.top + 24) dy = y < rect.top - 20 ? -36 : -16;
      if (x > rect.right - 24) dx = x > rect.right + 20 ? 36 : 16;
      else if (x < rect.left + 24) dx = x < rect.left - 20 ? -36 : -16;
      if (dy !== 0 || dx !== 0) {
        boxEl.scrollTop += dy;
        boxEl.scrollLeft += dx;
        const clampX = Math.max(rect.left + 40, Math.min(rect.right - 10, x));
        const clampY = Math.max(rect.top + 28, Math.min(rect.bottom - 10, y));
        const el = document.elementFromPoint(clampX, clampY)?.closest('td[data-rc]') as HTMLElement | null;
        if (el?.dataset.rc) {
          const [rStr, cStr] = el.dataset.rc.split(',');
          const nr = parseInt(rStr, 10);
          const nc = parseInt(cStr, 10);
          if (!Number.isNaN(nr) && !Number.isNaN(nc)) setSelFocus([nr, nc]);
        }
      }
    }, 45);

    return () => {
      window.removeEventListener('mouseup', onWinUp);
      window.removeEventListener('mousemove', onWinMove);
      window.clearInterval(timer);
    };
  }, [dragging]);

  const handleMapTableKeyDown = (ev: React.KeyboardEvent<HTMLDivElement>) => {
    if (editingCell !== null || !payload) return;
    const tag = (ev.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    const maxR = Math.max(0, payload.phys_matrix.length - 1);
    const maxC = Math.max(0, (payload.phys_matrix[0]?.length ?? 1) - 1);
    const key = ev.key;
    const code = ev.code;

    if ((ev.ctrlKey || ev.metaKey) && (key.toLowerCase() === 'a' || key.toLowerCase() === 'ф')) {
      ev.preventDefault();
      setSelAnchor([0, 0]);
      setSelFocus([maxR, maxC]);
      return;
    }

    if (key === 'w' || key === 'W' || key === 'ц' || key === 'Ц') {
      ev.preventDefault();
      reshapeCols(mapDef.cols - 1);
      return;
    }
    if (key === 'm' || key === 'M' || key === 'ь' || key === 'Ь') {
      ev.preventDefault();
      reshapeCols(mapDef.cols + 1);
      return;
    }

    let [nr, nc] = selFocus;
    let moved = true;
    if (key === 'ArrowDown' || code === 'Numpad2') nr = Math.min(maxR, nr + 1);
    else if (key === 'ArrowUp' || code === 'Numpad8') nr = Math.max(0, nr - 1);
    else if (key === 'ArrowRight' || code === 'Numpad6') nc = Math.min(maxC, nc + 1);
    else if (key === 'ArrowLeft' || code === 'Numpad4') nc = Math.max(0, nc - 1);
    else if (key === 'PageDown' || code === 'Numpad3') nr = Math.min(maxR, nr + 15);
    else if (key === 'PageUp' || code === 'Numpad9') nr = Math.max(0, nr - 15);
    else if (key === 'Home' || code === 'Numpad7') {
      if (ev.ctrlKey) { nr = 0; nc = 0; } else { nc = 0; }
    } else if (key === 'End' || code === 'Numpad1') {
      if (ev.ctrlKey) { nr = maxR; nc = maxC; } else { nc = maxC; }
    } else {
      moved = false;
    }

    if (!moved) return;
    ev.preventDefault();
    if (ev.shiftKey) {
      setSelFocus([nr, nc]);
    } else {
      setSelAnchor([nr, nc]);
      setSelFocus([nr, nc]);
    }
    const cellEl = mapScrollRef.current?.querySelector(`td[data-rc="${nr},${nc}"]`);
    cellEl?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [ctxMenu]);

  useEffect(() => {
    let cancelled = false;
    const snapKey = `${win.projectId}::${win.versionId}::${mapDef.id}::${mapDef.rows}x${mapDef.cols}`;
    api
      .getMapData(win.projectId, mapDef.id, win.versionId)
      .then((res) => {
        if (!cancelled) {
          setPayload(res);
          if (!initialValuesRef.current || initialValuesRef.current.key !== snapKey) {
            initialValuesRef.current = {
              key: snapKey,
              matrix: res.phys_matrix.map((row) => [...row]),
            };
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [win.projectId, win.versionId, mapDef.id, mapDef.rows, mapDef.cols, refreshTrigger]);

  const selCells = useMemo(() => {
    const r0 = Math.min(selAnchor[0], selFocus[0]);
    const r1 = Math.max(selAnchor[0], selFocus[0]);
    const c0 = Math.min(selAnchor[1], selFocus[1]);
    const c1 = Math.max(selAnchor[1], selFocus[1]);
    const cells: [number, number][] = [];
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) cells.push([r, c]);
    }
    return { r0, r1, c0, c1, cells };
  }, [selAnchor, selFocus]);

  const selStats = useMemo(() => {
    if (!payload || selCells.cells.length === 0) return null;
    let mn = Infinity;
    let mx = -Infinity;
    let sum = 0;
    for (const [r, c] of selCells.cells) {
      const v = payload.phys_matrix[r]?.[c] ?? 0;
      if (v < mn) mn = v;
      if (v > mx) mx = v;
      sum += v;
    }
    return {
      rows: selCells.r1 - selCells.r0 + 1,
      cols: selCells.c1 - selCells.c0 + 1,
      count: selCells.cells.length,
      min: mn,
      max: mx,
      avg: sum / selCells.cells.length,
      sum,
    };
  }, [payload, selCells]);

  const stats = useMemo(() => {
    if (!payload) return { min: 0, max: 1 };
    let min = Infinity;
    let max = -Infinity;
    for (const row of payload.phys_matrix) {
      for (const v of row) {
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    return { min, max: Math.max(min + 1e-6, max) };
  }, [payload]);

  const reshapeCols = (nextCols: number) => {
    const c = Math.max(1, Math.min(64, nextCols));
    const orig = initialShapeRef.current;
    const total = Math.max(1, orig.rows * orig.cols);
    const r = Math.max(1, Math.min(1024, Math.ceil(total / c)));
    const dims: 1 | 2 | 3 = r === 1 && c === 1 ? 1 : r === 1 || c === 1 ? 2 : 3;
    void onQuickUpdateDef({
      ...mapDef,
      cols: c,
      rows: r,
      dimensions: dims,
      x_axis: { ...mapDef.x_axis, length: c },
      y_axis: { ...mapDef.y_axis, length: r },
    });
  };

  const restoreInitialShape = () => {
    const orig = initialShapeRef.current;
    void onQuickUpdateDef({
      ...mapDef,
      cols: orig.cols,
      rows: orig.rows,
      dimensions: orig.dimensions,
      layout: orig.layout,
      x_axis: { ...mapDef.x_axis, length: orig.cols },
      y_axis: { ...mapDef.y_axis, length: orig.rows },
    });
  };

  const restoreInitialValues = async () => {
    if (!payload || mathBusy || !initialValuesRef.current) return;
    if (win.versionId === 'ori') {
      alert('Эталонная версия ORI защищена от изменений.');
      return;
    }
    const initMat = initialValuesRef.current.matrix;
    if (initMat.length !== payload.phys_matrix.length || (initMat[0]?.length ?? 0) !== (payload.phys_matrix[0]?.length ?? 0)) {
      return;
    }
    const selChangedSinceOpen = selCells.cells.some(
      ([r, c]) => Math.abs((payload.phys_matrix[r]?.[c] ?? 0) - (initMat[r]?.[c] ?? 0)) > 1e-6
    );
    const nextMat = payload.phys_matrix.map((row) => [...row]);
    if (selChangedSinceOpen) {
      for (const [r, c] of selCells.cells) {
        nextMat[r][c] = initMat[r][c];
      }
    } else {
      for (let r = 0; r < nextMat.length; r++) {
        for (let c = 0; c < nextMat[r].length; c++) {
          nextMat[r][c] = initMat[r][c];
        }
      }
    }
    setMathBusy(true);
    try {
      const updated = await api.updateMapData(win.projectId, mapDef.id, nextMat, syncDups);
      setPayload(updated);
      await onMutated();
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    } finally {
      setMathBusy(false);
    }
  };

  const runMath = async (op: MathOpType, customVal?: number) => {
    if (!payload || mathBusy) return;
    if (win.versionId === 'ori') {
      alert('Эталонная версия ORI защищена от изменений. Редактируйте рабочую версию.');
      return;
    }
    const v = customVal !== undefined ? customVal : parseFloat(mathVal.replace(',', '.')) || 0;
    let targetCells = selCells.cells;
    if (op === 'restore_ori') {
      const selHasMods = selCells.cells.some(
        ([r, c]) => Math.abs(payload.delta_matrix[r]?.[c] ?? 0) > 1e-6
      );
      if (!selHasMods && payload.modified_cells > 0) {
        // User clicked ORI without re-selecting modified cells -> restore entire map to ORI
        targetCells = [];
      }
    }
    setMathBusy(true);
    try {
      const updated = await api.applyMapMath(win.projectId, mapDef.id, op, v, targetCells, syncDups);
      setPayload(updated);
      await onMutated();
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    } finally {
      setMathBusy(false);
    }
  };

  const commitInline = async () => {
    if (!payload || !editingCell) return;
    const [er, ec] = editingCell;
    setEditingCell(null);
    if (win.versionId === 'ori') return;
    const parsed = parseFloat(editVal.replace(',', '.'));
    if (Number.isNaN(parsed)) return;
    const nextMat = payload.phys_matrix.map((r) => [...r]);
    nextMat[er][ec] = parsed;
    try {
      const updated = await api.updateMapData(win.projectId, mapDef.id, nextMat, syncDups);
      setPayload(updated);
      await onMutated();
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    }
  };

  if (!payload) {
    return <div className="mdi-empty">Чтение калибровки...</div>;
  }

  const prec = mapDef.formula.precision;
  const isScalar = mapDef.rows === 1 && mapDef.cols === 1;
  const sliceRow = Math.min(payload.phys_matrix.length - 1, selFocus[0]);

  return (
    <div
      className={`mdi-inner-wrap ${phosphorTheme ? 'phosphor-mode' : ''}`}
      onMouseUp={() => setDragging(false)}
    >
      {/* Compact WinOLS Map Math & Mode Strip */}
      <div className="mdi-mini-bar">
        <div className="mdi-bar-left">
          {(['phys', 'raw', 'delta', 'percent', 'org', 'org_mod'] as const).map((m) => (
            <button
              key={m}
              className={`mdi-tiny-btn ${dispMode === m ? 'active' : ''}`}
              onClick={() => setDispMode(m)}
              title={
                m === 'phys'
                  ? 'Физические значения с фактором и смещением'
                  : m === 'raw'
                  ? '×1 — сырые значения без множителя (Raw)'
                  : m === 'delta'
                  ? 'Δ — разница (MOD − ORI)'
                  : m === 'percent'
                  ? '% — изменение в процентах от ORI'
                  : m === 'org'
                  ? 'Org — просмотр оригинальных значений ORI без изменения прошивки'
                  : 'Org/Mod — показать сток и модифицированное значение вместе'
              }
            >
              {m === 'phys'
                ? mapDef.unit || 'Физ'
                : m === 'raw'
                ? '×1'
                : m === 'delta'
                ? 'Δ'
                : m === 'percent'
                ? '%'
                : m === 'org'
                ? 'Org'
                : 'Org/M'}
            </button>
          ))}
          <span className="mdi-sep" />
          <input
            type="number"
            step="any"
            className="mdi-tiny-input"
            value={mathVal}
            onChange={(e) => setMathVal(e.target.value)}
          />
          <button className="mdi-tiny-btn" disabled={mathBusy} onClick={() => void runMath('add')} title="Прибавить">
            +Δ
          </button>
          <button
            className="mdi-tiny-btn"
            disabled={mathBusy}
            onClick={() => void runMath('add', -(parseFloat(mathVal.replace(',', '.')) || 0))}
            title="Вычесть"
          >
            −Δ
          </button>
          <button className="mdi-tiny-btn accent" disabled={mathBusy} onClick={() => void runMath('percent')} title="Процент">
            +%
          </button>
          <button className="mdi-tiny-btn" disabled={mathBusy} onClick={() => void runMath('set')} title="Задать точное значение">
            =
          </button>
          <button className="mdi-tiny-btn" disabled={mathBusy} onClick={() => void runMath('interpolate_2d')} title="2D Интерполяция">
            Int
          </button>
          <button className="mdi-tiny-btn" disabled={mathBusy} onClick={() => void runMath('smooth', 0.65)} title="Сглаживание пиков 3x3">
            Сгл
          </button>
          <button
            className="mdi-tiny-btn"
            disabled={mathBusy}
            onClick={() => void restoreInitialValues()}
            title="Вернуть изначальные значения карты до ваших правок (не сбрасывая Stage 1 в заводской ORI)"
          >
            ↶ До правок
          </button>
          <button
            className="mdi-tiny-btn danger"
            disabled={mathBusy}
            onClick={() => void runMath('restore_ori')}
            title="Вернуть сток ORI (для выделенных изменённых ячеек, или всей карты если выделены неизменённые)"
          >
            ORI
          </button>
        </div>

        <div className="mdi-bar-right">
          <button
            className={`mdi-tiny-btn ${mapDef.cols === 1 ? 'active' : ''}`}
            onClick={() => reshapeCols(1)}
            title="Выстроить все значения в 1 столбик (1×N)"
          >
            1ст
          </button>
          <button
            className={`mdi-tiny-btn ${mapDef.cols === 2 ? 'active' : ''}`}
            onClick={() => reshapeCols(2)}
            title="Выстроить в 2 столбца (2×N)"
          >
            2ст
          </button>
          <button
            className={`mdi-tiny-btn ${mapDef.cols === 4 ? 'active' : ''}`}
            onClick={() => reshapeCols(4)}
            title="Выстроить в 4 столбца (4×N)"
          >
            4ст
          </button>
          <button
            className="mdi-tiny-btn"
            onClick={() => reshapeCols(mapDef.cols - 1)}
            title="Уменьшить число столбцов (клавиша W)"
          >
            −ст
          </button>
          <button
            className="mdi-tiny-btn"
            onClick={() => reshapeCols(mapDef.cols + 1)}
            title="Увеличить число столбцов (клавиша M)"
          >
            +ст
          </button>
          <button
            className={`mdi-tiny-btn ${
              mapDef.cols !== initialShapeRef.current.cols ||
              mapDef.rows !== initialShapeRef.current.rows ||
              mapDef.layout !== initialShapeRef.current.layout
                ? 'accent'
                : ''
            }`}
            disabled={
              mapDef.cols === initialShapeRef.current.cols &&
              mapDef.rows === initialShapeRef.current.rows &&
              mapDef.layout === initialShapeRef.current.layout
            }
            onClick={restoreInitialShape}
            title={`Вернуть исходную форму карты (${initialShapeRef.current.cols}×${initialShapeRef.current.rows})`}
          >
            ↩ {initialShapeRef.current.cols}×{initialShapeRef.current.rows}
          </button>
          <span className="mdi-sep" />
          <button
            className={`mdi-tiny-btn ${mapDef.layout === 'col_major' ? 'active' : ''}`}
            onClick={() =>
              void onQuickUpdateDef({
                ...mapDef,
                layout: mapDef.layout === 'row_major' ? 'col_major' : 'row_major',
              })
            }
            title="Переключить обход матрицы: Горизонтальный (Bosch Row-Major) ⇄ Вертикальный (Denso Column-Major)"
          >
            {mapDef.layout === 'col_major' ? '↕ Vert (Denso)' : '↔ Row'}
          </button>
          {clipboardAddress !== null && (
            <>
              <button
                className="mdi-tiny-btn"
                onClick={() =>
                  void onQuickUpdateDef({
                    ...mapDef,
                    x_axis: { ...mapDef.x_axis, source: 'address', address: clipboardAddress },
                  })
                }
                title={`Привязать адрес из буфера (0x${clipboardAddress.toString(16).toUpperCase()}) как Ось X`}
              >
                📋→X
              </button>
              <button
                className="mdi-tiny-btn"
                onClick={() =>
                  void onQuickUpdateDef({
                    ...mapDef,
                    y_axis: { ...mapDef.y_axis, source: 'address', address: clipboardAddress },
                  })
                }
                title={`Привязать адрес из буфера (0x${clipboardAddress.toString(16).toUpperCase()}) как Ось Y`}
              >
                📋→Y
              </button>
            </>
          )}
          {mapDef.duplicate_addresses.length > 0 && (
            <label className="mdi-sync-lbl" title="Синхронизировать кодовые банки (МКПП/АКПП)">
              <input
                type="checkbox"
                checked={syncDups}
                onChange={(e) => setSyncDups(e.target.checked)}
              />
              <span>Sync×{mapDef.duplicate_addresses.length + 1}</span>
            </label>
          )}
          <button className="mdi-tiny-btn" onClick={() => onJumpHex(mapDef.address)}>
            Hex
          </button>
          {onOpenVersionCopy && win.versionId !== 'ori' && (
            <button
              className="mdi-tiny-btn active"
              onClick={() => onOpenVersionCopy(mapDef, 'ori')}
              title="Открыть эту же карту из оригинала (ORI) в отдельном окне рядом для сравнения"
            >
              ◫ +ORI
            </button>
          )}
          <button
            className="mdi-tiny-btn"
            onClick={() => onEditProperties(mapDef)}
            title="Свойства карты (Alt+Enter)"
          >
            ⚙ Свойства
          </button>
        </div>
      </div>

      {/* Content according to WinOLS bottom tab [Text | 2d | 3d] */}
      {win.subView === 'text' && (
        <div
          className="winols-matrix-canvas"
          onContextMenu={(ev) => {
            ev.preventDefault();
            setCtxMenu({ x: ev.clientX, y: ev.clientY });
          }}
        >
          {ctxMenu && (
            <div
              className="winols-context-menu"
              style={{ left: ctxMenu.x, top: ctxMenu.y }}
              onClick={(ev) => ev.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => {
                  const maxR = Math.max(0, payload.phys_matrix.length - 1);
                  const maxC = Math.max(0, (payload.phys_matrix[0]?.length ?? 1) - 1);
                  setSelAnchor([0, 0]);
                  setSelFocus([maxR, maxC]);
                  setCtxMenu(null);
                }}
              >
                <span>Выделить всю карту</span>
                <kbd>Ctrl+A</kbd>
              </button>
              <button
                type="button"
                onClick={() => {
                  const maxR = Math.max(0, payload.phys_matrix.length - 1);
                  const maxC = Math.max(0, (payload.phys_matrix[0]?.length ?? 1) - 1);
                  setSelFocus([maxR, maxC]);
                  setCtxMenu(null);
                }}
              >
                <span>Выделить до конца карты</span>
                <kbd>Ctrl+Shift+End</kbd>
              </button>
              <div className="winols-ctx-sep" />
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(`0x${mapDef.address.toString(16).toUpperCase()}`).catch(() => {});
                  setCtxMenu(null);
                }}
              >
                <span>Копировать адрес (0x{mapDef.address.toString(16).toUpperCase()})</span>
                <kbd>Ctrl+Shift+C</kbd>
              </button>
              <button
                type="button"
                onClick={() => {
                  localStorage.setItem('openols_map_props_clipboard_v1', JSON.stringify(mapDef));
                  setCtxMenu(null);
                }}
              >
                <span>Копировать свойства карты</span>
                <kbd>Ctrl+Alt+C</kbd>
              </button>
              <button
                type="button"
                onClick={() => {
                  onJumpHex(mapDef.address);
                  setCtxMenu(null);
                }}
              >
                <span>Перейти в Hex-дамп</span>
                <kbd>Hex</kbd>
              </button>
              <div className="winols-ctx-sep" />
              <button
                type="button"
                className="accent"
                onClick={() => {
                  setCtxMenu(null);
                  onEditProperties(mapDef);
                }}
              >
                <span>⚙ Свойства...</span>
                <kbd>Alt+Enter</kbd>
              </button>
            </div>
          )}
          <div className="winols-map-header-line" style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <span>
              {mapDef.name} ({mapDef.x_axis.name}
              {mapDef.dimensions === 3 ? `, ${mapDef.y_axis.name}` : ''})/{mapDef.unit || '-'}
              {mapDef.duplicate_addresses.length > 0 && (
                <span style={{ color: '#38bdf8', marginLeft: 6 }}>
                  (Parallel ×{mapDef.duplicate_addresses.length + 1})
                </span>
              )}
            </span>
            {selStats && (
              <span style={{ color: '#94a3b8', fontSize: 10.5 }}>
                Выбор: {selStats.cols}×{selStats.rows} (={selStats.count}) • [{selStats.min.toFixed(prec)}..
                {selStats.max.toFixed(prec)}] • Ø {selStats.avg.toFixed(prec)} • Σ {selStats.sum.toFixed(prec)}
              </span>
            )}
          </div>

          {isScalar ? (
            /* WinOLS Scalar Constant (_C) Crosshair View — exact match to winols.ru/redactor_winols/ image-13.png */
            <div className="winols-scalar-crosshair">
              <div className="crosshair-h" />
              <div className="crosshair-v" />
              <div
                className={`scalar-value-box ${Math.abs(payload.delta_matrix[0][0]) > 1e-5 ? 'mod' : ''}`}
                onDoubleClick={() => {
                  setEditingCell([0, 0]);
                  setEditVal(payload.phys_matrix[0][0].toFixed(prec));
                }}
                title="Двойной клик — изменить одиночный лимитер / константу (_C)"
              >
                {editingCell ? (
                  <input
                    autoFocus
                    className="cell-inline-input"
                    value={editVal}
                    onChange={(e) => setEditVal(e.target.value)}
                    onBlur={commitInline}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void commitInline();
                      if (e.key === 'Escape') setEditingCell(null);
                    }}
                  />
                ) : (
                  <>
                    <span className="scalar-main">{payload.phys_matrix[0][0].toFixed(prec)}</span>
                    <span className="scalar-sub">
                      ORI: {payload.ori_phys_matrix[0][0].toFixed(prec)} {mapDef.unit}
                    </span>
                    {(mapDef.data_type === 'u8' || mapDef.data_type === 'u16') && (
                      <div
                        style={{ display: 'flex', gap: 3, marginTop: 6 }}
                        onClick={(ev) => ev.stopPropagation()}
                        title="Bit-KF: побитовое отображение и переключение флагов по адресу"
                      >
                        {Array.from({ length: 8 }, (_, i) => 7 - i).map((bitIdx) => {
                          const rawInt = Math.max(0, Math.round(payload.raw_matrix[0][0]));
                          const bitOn = ((rawInt >> bitIdx) & 1) === 1;
                          return (
                            <button
                              key={bitIdx}
                              type="button"
                              className={`mdi-tiny-btn ${bitOn ? 'accent' : ''}`}
                              style={{ padding: '1px 4px', fontSize: 10 }}
                              onClick={async () => {
                                if (win.versionId === 'ori') return;
                                const toggledRaw = rawInt ^ (1 << bitIdx);
                                const toggledPhys =
                                  toggledRaw * mapDef.formula.factor + mapDef.formula.offset;
                                const updated = await api.updateMapData(
                                  win.projectId,
                                  mapDef.id,
                                  [[toggledPhys]],
                                  syncDups
                                );
                                setPayload(updated);
                                await onMutated();
                              }}
                            >
                              b{bitIdx}:{bitOn ? 1 : 0}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          ) : (
            <div
              ref={mapScrollRef}
              tabIndex={0}
              className="winols-table-scroll"
              style={{ outline: 'none' }}
              onKeyDown={handleMapTableKeyDown}
            >
              <table className="winols-grid-table">
                <thead>
                  <tr>
                    <th
                      className="w-axis-corner"
                      style={{ cursor: 'pointer' }}
                      title="Клик — выделить всю карту (Ctrl+A)"
                      onClick={() => {
                        mapScrollRef.current?.focus();
                        setSelAnchor([0, 0]);
                        setSelFocus([
                          Math.max(0, payload.phys_matrix.length - 1),
                          Math.max(0, (payload.phys_matrix[0]?.length ?? 1) - 1),
                        ]);
                      }}
                    >
                      {mapDef.dimensions === 3
                        ? `${mapDef.y_axis.unit || 'Y'} \\ ${mapDef.x_axis.unit || 'X'}`
                        : mapDef.x_axis.unit || '-'}
                    </th>
                    {payload.x_values.map((xv, ci) => (
                      <th
                        key={ci}
                        className="w-axis-x"
                        title="Клик — выделить столбец (Shift+Клик — расширить)"
                        onClick={(ev) => {
                          mapScrollRef.current?.focus();
                          const maxR = Math.max(0, payload.phys_matrix.length - 1);
                          if (ev.shiftKey) {
                            setSelFocus([maxR, ci]);
                          } else {
                            setSelAnchor([0, ci]);
                            setSelFocus([maxR, ci]);
                          }
                        }}
                      >
                        {xv.toFixed(mapDef.x_axis.formula.precision)}
                      </th>
                    ))}
                    {mapDef.right_panel !== 'none' && (
                      <th className="w-axis-x" style={{ minWidth: 52 }} title="Правая сторона: Диаграммы (WinOLS)">
                        ▤
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {payload.phys_matrix.map((row, ri) => (
                    <tr key={ri}>
                      <th
                        className="w-axis-y"
                        title="Клик — выделить строку (Shift+Клик — расширить)"
                        onClick={(ev) => {
                          mapScrollRef.current?.focus();
                          const maxC = Math.max(0, (payload.phys_matrix[0]?.length ?? 1) - 1);
                          if (ev.shiftKey) {
                            setSelFocus([ri, maxC]);
                          } else {
                            setSelAnchor([ri, 0]);
                            setSelFocus([ri, maxC]);
                          }
                        }}
                      >
                        {mapDef.dimensions === 3
                          ? (payload.y_values[ri] ?? ri).toFixed(mapDef.y_axis.formula.precision)
                          : mapDef.unit || 'val'}
                      </th>
                      {row.map((pv, ci) => {
                        const dv = payload.delta_matrix[ri][ci];
                        const pct = payload.percent_matrix[ri][ci];
                        const rv = payload.raw_matrix[ri][ci];
                        const isMod = Math.abs(dv) > 1e-5;
                        const inSel =
                          ri >= selCells.r0 &&
                          ri <= selCells.r1 &&
                          ci >= selCells.c0 &&
                          ci <= selCells.c1;

                        let txt = pv.toFixed(prec);
                        if (mapDef.number_format === 'hex') {
                          const bits = mapDef.data_type === 'u8' || mapDef.data_type === 'i8' ? 2 : mapDef.data_type === 'u16' || mapDef.data_type === 'i16' ? 4 : 8;
                          const mask = bits === 2 ? 0xff : bits === 4 ? 0xffff : 0xffffffff;
                          txt = ((Math.round(rv) & mask) >>> 0).toString(16).toUpperCase().padStart(bits, '0');
                        } else if (mapDef.number_format === 'binary') {
                          const bits = mapDef.data_type === 'u8' || mapDef.data_type === 'i8' ? 8 : 16;
                          const mask = bits === 8 ? 0xff : 0xffff;
                          txt = ((Math.round(rv) & mask) >>> 0).toString(2).padStart(bits, '0');
                        } else if (dispMode === 'raw') {
                          txt = String(Math.round(rv));
                        } else if (dispMode === 'org' || mapDef.show_orig) {
                          txt = payload.ori_phys_matrix[ri][ci].toFixed(prec);
                        } else if (dispMode === 'org_mod') {
                          const ov = payload.ori_phys_matrix[ri][ci];
                          txt = isMod ? `${ov.toFixed(prec)}→${pv.toFixed(prec)}` : pv.toFixed(prec);
                        } else if (dispMode === 'delta' || mapDef.show_diff) {
                          txt = (dv > 0 ? '+' : '') + dv.toFixed(prec);
                        } else if (dispMode === 'percent' || mapDef.show_percent) {
                          txt = (pct > 0 ? '+' : '') + pct.toFixed(1) + '%';
                        }

                        const norm = (pv - stats.min) / (stats.max - stats.min);
                        const bgStyle = phosphorTheme
                          ? undefined
                          : {
                              backgroundColor: `rgba(${Math.round(25 + norm * 195)}, ${Math.round(
                                55 + (1 - Math.abs(norm - 0.5) * 1.6) * 115
                              )}, ${Math.round(165 * (1 - norm) + 35)}, ${isMod ? 0.44 : 0.22})`,
                            };

                        return (
                          <td
                            key={ci}
                            data-rc={`${ri},${ci}`}
                            className={`w-val-cell ${isMod ? (dv > 0 ? 'mod-up' : 'mod-dn') : ''} ${
                              inSel ? 'selected' : ''
                            }`}
                            style={bgStyle}
                            title={`ORI: ${payload.ori_phys_matrix[ri][ci].toFixed(prec)} | MOD: ${pv.toFixed(
                              prec
                            )} | Δ: ${dv.toFixed(prec)}`}
                            onMouseDown={(ev) => {
                              mapScrollRef.current?.focus();
                              dragPtrRef.current = { x: ev.clientX, y: ev.clientY };
                              if (ev.shiftKey) {
                                setSelFocus([ri, ci]);
                              } else {
                                setSelAnchor([ri, ci]);
                                setSelFocus([ri, ci]);
                              }
                              setDragging(true);
                            }}
                            onMouseEnter={() => {
                              if (dragging) setSelFocus([ri, ci]);
                            }}
                            onDoubleClick={() => {
                              setEditingCell([ri, ci]);
                              setEditVal(pv.toFixed(prec));
                            }}
                          >
                            {editingCell && editingCell[0] === ri && editingCell[1] === ci ? (
                              <input
                                autoFocus
                                className="cell-inline-input"
                                value={editVal}
                                onChange={(e) => setEditVal(e.target.value)}
                                onBlur={commitInline}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') void commitInline();
                                  if (e.key === 'Escape') setEditingCell(null);
                                }}
                              />
                            ) : (
                              txt
                            )}
                          </td>
                        );
                      })}
                      {mapDef.right_panel !== 'none' && (() => {
                        const rowAvg = row.reduce((a, b) => a + b, 0) / Math.max(1, row.length);
                        const span = Math.max(1e-6, stats.max - stats.min);
                        const pctBar = Math.max(4, Math.min(100, Math.round(((rowAvg - stats.min) / span) * 100)));
                        return (
                          <td
                            style={{ padding: '1px 3px', background: '#05080d', minWidth: 52 }}
                            title={`Среднее по строке: ${rowAvg.toFixed(prec)} ${mapDef.unit}`}
                          >
                            <div
                              style={{
                                height: 10,
                                width: `${pctBar}%`,
                                background: phosphorTheme ? '#22c55e' : '#38bdf8',
                                borderRadius: 1,
                              }}
                            />
                          </td>
                        );
                      })()}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {win.subView === '2d' && (
        <div className="mdi-2d-slice-wrap">
          <div className="winols-map-header-line">
            2D Профиль строки #{sliceRow + 1} • Зелёный = ORI • Красный/Жёлтый = MOD
          </div>
          <svg viewBox="0 0 540 240" className="mdi-slice-svg">
            <rect x="0" y="0" width="540" height="240" fill="#000000" />
            {[0.2, 0.4, 0.6, 0.8].map((g, idx) => (
              <line
                key={idx}
                x1="32"
                y1={16 + g * 200}
                x2="520"
                y2={16 + g * 200}
                stroke="#0d351e"
                strokeWidth="1"
              />
            ))}
            <polyline
              fill="none"
              stroke="#00ff41"
              strokeWidth="1.8"
              points={payload.ori_phys_matrix[sliceRow]
                .map((v, idx, arr) => {
                  const x = 32 + (idx / Math.max(1, arr.length - 1)) * 488;
                  const y = 216 - ((v - stats.min) / (stats.max - stats.min)) * 192;
                  return `${x},${y}`;
                })
                .join(' ')}
            />
            <polyline
              fill="none"
              stroke="#ff3b30"
              strokeWidth="2.2"
              points={payload.phys_matrix[sliceRow]
                .map((v, idx, arr) => {
                  const x = 32 + (idx / Math.max(1, arr.length - 1)) * 488;
                  const y = 216 - ((v - stats.min) / (stats.max - stats.min)) * 192;
                  return `${x},${y}`;
                })
                .join(' ')}
            />
          </svg>
        </div>
      )}

      {win.subView === '3d' && (
        <Surface3D
          physMatrix={payload.phys_matrix}
          oriMatrix={payload.ori_phys_matrix}
          xValues={payload.x_values}
          yValues={payload.y_values}
          xLabel={`${mapDef.x_axis.name} (${mapDef.x_axis.unit})`}
          yLabel={`${mapDef.y_axis.name} (${mapDef.y_axis.unit})`}
          zLabel={`${mapDef.name} (${mapDef.unit})`}
          showOriWireframe={true}
        />
      )}
    </div>
  );
};

/* ============================================================================
 * Child 2: Hexdump MDI Window Body (Text + 2d Red-Frame Oscilloscope + 3d)
 * ============================================================================ */
const MdiHexdumpWindowBody: React.FC<{
  win: MdiWindowState;
  partnerWin: MdiWindowState | null;
  connectWindows: boolean;
  compareShift: number;
  phosphorTheme: boolean;
  totalSize: number;
  sharedOffset: number;
  onChangeOffset: (winId: string, nextOff: number) => void;
  dataType: DataType;
  byteOrder: ByteOrder;
  maps: MapDefinition[];
  onOpenMapWindow: (map: MapDefinition) => void;
  onPreviewMap: (map: MapDefinition) => void;
  onCopyAddressToClipboard: (addr: number) => void;
  onCopyRangeToPartner: (
    srcProjId: string,
    srcVerId: string,
    dstProjId: string,
    dstVerId: string,
    startAddr: number,
    endAddr: number
  ) => Promise<void>;
  onCreatedMap: (map: MapDefinition) => void;
  onMutated: () => Promise<void> | void;
  refreshTrigger: number;
}> = ({
  win,
  partnerWin,
  connectWindows,
  compareShift,
  phosphorTheme,
  totalSize,
  sharedOffset,
  onChangeOffset,
  dataType,
  byteOrder,
  maps,
  onOpenMapWindow,
  onPreviewMap,
  onCopyAddressToClipboard,
  onCopyRangeToPartner,
  onCreatedMap,
  onMutated,
  refreshTrigger,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hexBodyRef = useRef<HTMLDivElement | null>(null);
  const lastMouseYRef = useRef<number>(0);
  const [cols, setCols] = useState<number>(16);
  const [radix, setRadix] = useState<'dec' | 'hex' | 'bin'>('dec');
  const [hexViewMode, setHexViewMode] = useState<'mod' | 'delta' | 'percent' | 'org'>('mod');
  const [samples2d, setSamples2d] = useState<number>(384);
  const [selStart, setSelStart] = useState<number | null>(null);
  const [selEnd, setSelEnd] = useState<number | null>(null);
  const [dragging, setDragging] = useState<boolean>(false);
  const [editingAddr, setEditingAddr] = useState<number | null>(null);
  const [editTxt, setEditTxt] = useState<string>('');
  const [resizeTick, setResizeTick] = useState<number>(0);

  const effectiveOffset = connectWindows ? sharedOffset : win.localOffset;
  const elemSize = dataTypeByteSize(dataType);
  const rowStride = cols * elemSize;
  const rowsVisible = 20;
  const fetchBytes =
    win.subView === '2d' ? Math.min(131072, samples2d * elemSize) : rowsVisible * rowStride + 64;

  const cmpProjId =
    partnerWin && partnerWin.projectId !== win.projectId ? partnerWin.projectId : null;
  const cmpVerId = partnerWin ? partnerWin.versionId : 'ori';

  const [slice, setSlice] = useState<{
    offset: number;
    active: Uint8Array;
    compare: Uint8Array;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const safeOff = Math.max(0, Math.min(Math.max(0, totalSize - elemSize), effectiveOffset));
    api
      .getBinarySlice(
        win.projectId,
        safeOff,
        Math.max(256, fetchBytes),
        cmpVerId,
        cmpProjId,
        connectWindows ? compareShift : 0,
        win.versionId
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
    win.projectId,
    win.versionId,
    effectiveOffset,
    fetchBytes,
    totalSize,
    elemSize,
    cmpVerId,
    cmpProjId,
    connectWindows,
    compareShift,
    refreshTrigger,
  ]);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el || win.subView !== '2d') return;
    const obs = new ResizeObserver(() => setResizeTick((t) => t + 1));
    obs.observe(el);
    return () => obs.disconnect();
  }, [win.subView]);

  // Authentic WinOLS 2D Oscilloscope with Green Grid + Red Map Frames (image-14.png!)
  const visible2dMapFrames = useMemo(() => {
    if (!slice || win.subView !== '2d') return [];
    const winStart = slice.offset;
    const winEnd = slice.offset + slice.active.length;
    const span = Math.max(1, winEnd - winStart);
    return maps
      .map((m) => {
        const bLen = m.rows * m.cols * dataTypeByteSize(m.data_type);
        const mEnd = m.address + bLen;
        if (mEnd <= winStart || m.address >= winEnd) return null;
        const leftPct = Math.max(0, ((m.address - winStart) / span) * 100);
        const rightPct = Math.min(100, ((mEnd - winStart) / span) * 100);
        return {
          map: m,
          leftPct,
          widthPct: Math.max(1.2, rightPct - leftPct),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [slice, win.subView, maps]);

  useEffect(() => {
    if (win.subView !== '2d' || !slice || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(240, canvas.clientWidth || 600);
    const h = Math.max(160, canvas.clientHeight || 300);
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Pure black background + dark phosphor-green oscilloscope grid (exact WinOLS style!)
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, h);

    const padTop = 22;
    const padBot = 20;
    const plotH = Math.max(40, h - padTop - padBot);

    ctx.strokeStyle = '#0b2e18';
    ctx.lineWidth = 1;
    for (let gx = 0; gx <= 16; gx++) {
      const x = (gx / 16) * w;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h - padBot);
      ctx.stroke();
      if (gx % 2 === 0 && gx < 16) {
        const lblAddr = slice.offset + Math.floor((gx / 16) * slice.active.length);
        ctx.fillStyle = '#1fa84f';
        ctx.font = '10px Consolas, monospace';
        ctx.fillText(lblAddr.toString(16).toUpperCase().padStart(5, '0'), x + 3, h - 5);
      }
    }
    for (let gy = 0; gy <= 10; gy++) {
      const y = (gy / 10) * (h - padBot);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    const n = Math.floor(slice.active.length / elemSize);
    if (n < 2) return;

    const valsA = new Float64Array(n);
    const valsB = new Float64Array(n);
    let vMin = Infinity;
    let vMax = -Infinity;
    for (let i = 0; i < n; i++) {
      const va = readValueAt(slice.active, i * elemSize, dataType, byteOrder) ?? 0;
      const vb = readValueAt(slice.compare, i * elemSize, dataType, byteOrder) ?? va;
      valsA[i] = Number.isFinite(va) ? va : 0;
      valsB[i] = Number.isFinite(vb) ? vb : 0;
      if (valsA[i] < vMin) vMin = valsA[i];
      if (valsB[i] < vMin) vMin = valsB[i];
      if (valsA[i] > vMax) vMax = valsA[i];
      if (valsB[i] > vMax) vMax = valsB[i];
    }
    const vSpan = Math.max(1, vMax - vMin);

    // Partner / ORI comparison trace (blue/cyan)
    ctx.strokeStyle = '#1d9bf0';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * w;
      const y = h - padBot - 4 - ((valsB[i] - vMin) / vSpan) * (plotH - 8);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Primary WinOLS Phosphor Green trace + red diff segments!
    ctx.strokeStyle = '#00ff41';
    ctx.lineWidth = 1.45;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * w;
      const y = h - padBot - 4 - ((valsA[i] - vMin) / vSpan) * (plotH - 8);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Highlight differences in bright red directly on waveform
    ctx.strokeStyle = '#ff3b30';
    ctx.lineWidth = 2.1;
    ctx.beginPath();
    let inRun = false;
    for (let i = 0; i < n; i++) {
      if (Math.abs(valsA[i] - valsB[i]) > 1e-6) {
        const x = (i / (n - 1)) * w;
        const y = h - padBot - 4 - ((valsA[i] - vMin) / vSpan) * (plotH - 8);
        if (!inRun) {
          ctx.moveTo(x, y);
          inRun = true;
        } else {
          ctx.lineTo(x, y);
        }
      } else {
        inRun = false;
      }
    }
    ctx.stroke();
  }, [win.subView, slice, elemSize, dataType, byteOrder, resizeTick]);

  const selRange = useMemo(() => {
    if (selStart === null || selEnd === null) return null;
    const lo = Math.min(selStart, selEnd);
    const hi = Math.max(selStart, selEnd) + elemSize;
    return { start: lo, end: hi, count: Math.max(1, Math.floor((hi - lo) / elemSize)) };
  }, [selStart, selEnd, elemSize]);

  // Global mouseup + drag-to-edge auto-scroll while selecting with LMB
  useEffect(() => {
    if (!dragging) return;
    const onWinUp = () => setDragging(false);
    const onWinMove = (ev: MouseEvent) => {
      lastMouseYRef.current = ev.clientY;
    };
    window.addEventListener('mouseup', onWinUp);
    window.addEventListener('mousemove', onWinMove);

    const timer = window.setInterval(() => {
      const box = hexBodyRef.current?.getBoundingClientRect();
      if (!box) return;
      const y = lastMouseYRef.current;
      let deltaRows = 0;
      if (y > box.bottom - 22) {
        deltaRows = y > box.bottom + 24 ? 3 : 1;
      } else if (y < box.top + 22) {
        deltaRows = y < box.top - 24 ? -3 : -1;
      }
      if (deltaRows !== 0) {
        const maxOff = Math.max(0, totalSize - rowStride);
        const nextOff = Math.max(0, Math.min(maxOff, effectiveOffset + deltaRows * rowStride));
        if (nextOff !== effectiveOffset) {
          onChangeOffset(win.id, nextOff);
          setSelEnd((prev) => {
            const base = prev ?? effectiveOffset;
            return Math.max(0, Math.min(Math.max(0, totalSize - elemSize), base + deltaRows * rowStride));
          });
        }
      }
    }, 60);

    return () => {
      window.removeEventListener('mouseup', onWinUp);
      window.removeEventListener('mousemove', onWinMove);
      window.clearInterval(timer);
    };
  }, [dragging, effectiveOffset, rowStride, totalSize, elemSize, onChangeOffset, win.id]);

  // WinOLS keyboard + Numpad navigation & Shift+Arrow/PageDown selection with auto-scroll
  const handleHexKeyDown = (ev: React.KeyboardEvent<HTMLDivElement>) => {
    if (editingAddr !== null) return;
    const tag = (ev.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    const code = ev.code;
    const key = ev.key;
    const maxAddr = Math.max(0, totalSize - elemSize);
    const cur = selEnd ?? selStart ?? effectiveOffset;
    let nextAddr: number | null = null;

    if (key === 'ArrowRight' || code === 'Numpad6') {
      nextAddr = Math.min(maxAddr, cur + elemSize);
    } else if (key === 'ArrowLeft' || code === 'Numpad4') {
      nextAddr = Math.max(0, cur - elemSize);
    } else if (key === 'ArrowDown' || code === 'Numpad2') {
      nextAddr = Math.min(maxAddr, cur + rowStride);
    } else if (key === 'ArrowUp' || code === 'Numpad8') {
      nextAddr = Math.max(0, cur - rowStride);
    } else if (key === 'PageDown' || code === 'Numpad3') {
      nextAddr = Math.min(maxAddr, cur + Math.max(1, rowsVisible - 1) * rowStride);
    } else if (key === 'PageUp' || code === 'Numpad9') {
      nextAddr = Math.max(0, cur - Math.max(1, rowsVisible - 1) * rowStride);
    } else if (key === 'Home' || code === 'Numpad7') {
      nextAddr = ev.ctrlKey ? 0 : Math.floor(cur / rowStride) * rowStride;
    } else if (key === 'End' || code === 'Numpad1') {
      nextAddr = ev.ctrlKey
        ? maxAddr
        : Math.min(maxAddr, Math.floor(cur / rowStride) * rowStride + (cols - 1) * elemSize);
    } else if (key === 'w' || key === 'W' || key === 'ц' || key === 'Ц') {
      ev.preventDefault();
      setCols((c) => Math.max(4, c - 1));
      return;
    } else if (key === 'm' || key === 'M' || key === 'ь' || key === 'Ь') {
      ev.preventDefault();
      setCols((c) => Math.min(32, c + 1));
      return;
    } else if ((key === 'k' || key === 'K' || key === 'л' || key === 'Л') && selRange) {
      ev.preventDefault();
      void quickCreateMap();
      return;
    }

    if (nextAddr === null) return;
    ev.preventDefault();
    if (ev.shiftKey) {
      if (selStart === null) setSelStart(cur);
      setSelEnd(nextAddr);
    } else {
      setSelStart(nextAddr);
      setSelEnd(nextAddr);
    }

    const viewEnd = effectiveOffset + rowsVisible * rowStride;
    if (nextAddr < effectiveOffset) {
      const targetOff = Math.floor(nextAddr / rowStride) * rowStride;
      onChangeOffset(win.id, Math.max(0, targetOff));
    } else if (nextAddr >= viewEnd) {
      const targetRow = Math.floor(nextAddr / rowStride) - rowsVisible + 1;
      const targetOff = Math.max(0, Math.min(Math.max(0, totalSize - rowStride), targetRow * rowStride));
      onChangeOffset(win.id, targetOff);
    }
  };

  const formatCell = (val: number, cmpVal: number | null): string => {
    if (hexViewMode === 'delta' && cmpVal !== null) {
      const d = val - cmpVal;
      return (d > 0 ? '+' : '') + (dataType === 'f32' ? d.toFixed(2) : String(Math.round(d)));
    }
    if (hexViewMode === 'percent' && cmpVal !== null) {
      const p = Math.abs(cmpVal) > 1e-9 ? ((val - cmpVal) / Math.abs(cmpVal)) * 100 : 0;
      return (p > 0 ? '+' : '') + p.toFixed(1) + '%';
    }
    const targetVal = hexViewMode === 'org' && cmpVal !== null ? cmpVal : val;
    if (dataType === 'f32') return Number.isFinite(targetVal) ? targetVal.toFixed(2) : '0.00';
    if (radix === 'hex') {
      const mask = elemSize === 1 ? 0xff : elemSize === 2 ? 0xffff : 0xffffffff;
      const u = ((Math.round(targetVal) & mask) >>> 0);
      return u.toString(16).toUpperCase().padStart(elemSize * 2, '0');
    }
    if (radix === 'bin') {
      const bits = elemSize === 1 ? 8 : 16;
      const mask = bits === 8 ? 0xff : 0xffff;
      return (((Math.round(targetVal) & mask) >>> 0)).toString(2).padStart(bits, '0');
    }
    return String(Math.round(targetVal)).padStart(elemSize === 1 ? 3 : 5, '0');
  };

  const submitCell = async () => {
    if (editingAddr === null) return;
    const addr = editingAddr;
    setEditingAddr(null);
    if (win.versionId === 'ori') {
      alert('Окно ORI защищено от изменений.');
      return;
    }
    const parsed =
      radix === 'hex' && dataType !== 'f32'
        ? parseInt(editTxt, 16)
        : radix === 'bin' && dataType !== 'f32'
        ? parseInt(editTxt, 2)
        : parseFloat(editTxt.replace(',', '.'));
    if (Number.isNaN(parsed)) return;
    try {
      await api.writeDirectValues(win.projectId, addr, dataType, byteOrder, [parsed], win.versionId);
      await onMutated();
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    }
  };

  const quickCreateMap = async () => {
    if (!selRange) return;
    const estRows = Math.max(1, Math.floor(selRange.count / cols));
    const estCols = selRange.count < cols ? selRange.count : cols;
    try {
      const created = await api.createMapFromSelection(win.projectId, {
        name: `User Map @ 0x${selRange.start.toString(16).toUpperCase()}`,
        category: 'My maps',
        unit: '',
        address: selRange.start,
        rows: estRows,
        cols: estCols,
        data_type: dataType,
        byte_order: byteOrder,
        factor: 1.0,
        offset: 0.0,
        precision: 0,
      });
      onCreatedMap(created);
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    }
  };

  // Build quick 3D preview matrix from current slice if user clicks '3d' inside Hexdump window
  const hex3dMatrix = useMemo(() => {
    if (win.subView !== '3d' || !slice) return [[0, 0], [0, 0]];
    const mat: number[][] = [];
    for (let r = 0; r < 12; r++) {
      const row: number[] = [];
      for (let c = 0; c < cols; c++) {
        const off = (r * cols + c) * elemSize;
        row.push(readValueAt(slice.active, off, dataType, byteOrder) ?? 0);
      }
      mat.push(row);
    }
    return mat;
  }, [win.subView, slice, cols, elemSize, dataType, byteOrder]);

  return (
    <div
      className={`mdi-inner-wrap ${phosphorTheme ? 'phosphor-mode' : ''}`}
      onMouseUp={() => setDragging(false)}
    >
      <div className="mdi-mini-bar">
        <div className="mdi-bar-left">
          <button
            className={`mdi-tiny-btn ${radix === 'dec' ? 'active' : ''}`}
            onClick={() => setRadix('dec')}
            title="Десятичный формат (255 / Base 10)"
          >
            255
          </button>
          <button
            className={`mdi-tiny-btn ${radix === 'hex' ? 'active' : ''}`}
            onClick={() => setRadix('hex')}
            title="Шестнадцатеричный формат (FF / Base 16)"
          >
            FF
          </button>
          <button
            className={`mdi-tiny-btn ${radix === 'bin' ? 'active' : ''}`}
            onClick={() => setRadix('bin')}
            title="Двоичный формат (111 / Base 2)"
          >
            111
          </button>
          <span className="mdi-sep" />
          <button
            className={`mdi-tiny-btn ${hexViewMode === 'delta' ? 'active' : ''}`}
            onClick={() => setHexViewMode((m) => (m === 'delta' ? 'mod' : 'delta'))}
            title="Δ — показать разницу (MOD − ORI)"
          >
            Δ
          </button>
          <button
            className={`mdi-tiny-btn ${hexViewMode === 'percent' ? 'active' : ''}`}
            onClick={() => setHexViewMode((m) => (m === 'percent' ? 'mod' : 'percent'))}
            title="% — показать изменение в процентах"
          >
            %
          </button>
          <button
            className={`mdi-tiny-btn ${hexViewMode === 'org' ? 'active' : ''}`}
            onClick={() => setHexViewMode((m) => (m === 'org' ? 'mod' : 'org'))}
            title="Org — временный просмотр оригинальных значений ORI"
          >
            Org
          </button>
          {win.subView === 'text' ? (
            <>
              <button className="mdi-tiny-btn" onClick={() => setCols((c) => Math.max(4, c - 1))}>
                W−
              </button>
              <span className="mdi-mono-lbl">{cols}c</span>
              <button className="mdi-tiny-btn" onClick={() => setCols((c) => Math.min(24, c + 1))}>
                M+
              </button>
            </>
          ) : (
            win.subView === '2d' &&
            [192, 384, 768, 1536].map((s) => (
              <button
                key={s}
                className={`mdi-tiny-btn ${samples2d === s ? 'active' : ''}`}
                onClick={() => setSamples2d(s)}
              >
                {s}w
              </button>
            ))
          )}
        </div>

        <div className="mdi-bar-right">
          {selRange && (
            <>
              <button
                className="mdi-tiny-btn"
                onClick={() => onCopyAddressToClipboard(selRange.start)}
                title="Скопировать начальный адрес выделения в буфер обмена осей (для быстрой привязки X/Y в Denso/Bosch)"
              >
                📋 Адрес
              </button>
              {partnerWin && partnerWin.versionId !== 'ori' && win.id !== partnerWin.id && (
                <button
                  className="mdi-tiny-btn accent"
                  onClick={() =>
                    void onCopyRangeToPartner(
                      win.projectId,
                      win.versionId,
                      partnerWin.projectId,
                      partnerWin.versionId,
                      selRange.start,
                      selRange.end
                    )
                  }
                  title={`Перенести выделенный блок (${selRange.count} яч.) в окно «${partnerWin.title}»`}
                >
                  → Перенести в другое окно ({selRange.count})
                </button>
              )}
              <button className="mdi-tiny-btn" onClick={() => void quickCreateMap()}>
                +Карта [K]
              </button>
            </>
          )}
          <span className="mdi-mono-lbl">
            0x{effectiveOffset.toString(16).toUpperCase().padStart(6, '0')}
          </span>
        </div>
      </div>

      {win.subView === 'text' && (
        <div
          ref={hexBodyRef}
          tabIndex={0}
          className="winols-hexdump-body"
          style={{ outline: 'none' }}
          onKeyDown={handleHexKeyDown}
          onWheel={(e) => {
            const step = (e.deltaY > 0 ? 3 : -3) * rowStride;
            const next = Math.max(0, Math.min(Math.max(0, totalSize - rowStride), effectiveOffset + step));
            onChangeOffset(win.id, next);
            if (dragging) {
              setSelEnd((prev) => {
                const base = prev ?? effectiveOffset;
                return Math.max(0, Math.min(Math.max(0, totalSize - elemSize), base + step));
              });
            }
          }}
        >
          <div className="winols-table-scroll">
            <table className="winols-hexdump-table">
              <tbody>
                {slice &&
                  Array.from({ length: rowsVisible }).map((_, ri) => {
                    const rowRel = ri * rowStride;
                    const rowAddr = slice.offset + rowRel;
                    if (rowAddr >= totalSize) return null;
                    return (
                      <tr key={rowAddr}>
                        <td
                          className="wh-addr"
                          style={{ cursor: 'pointer' }}
                          title="Ctrl+Клик — скопировать адрес строки в буфер обмена"
                          onClick={(ev) => {
                            if (ev.ctrlKey || ev.metaKey) {
                              onCopyAddressToClipboard(rowAddr);
                              const hexStr = `0x${rowAddr.toString(16).toUpperCase()}`;
                              void navigator.clipboard?.writeText(hexStr).catch(() => {});
                            }
                          }}
                        >
                          {rowAddr.toString(16).toUpperCase().padStart(6, '0')}
                        </td>
                        {Array.from({ length: cols }).map((_, ci) => {
                          const rel = rowRel + ci * elemSize;
                          const addr = slice.offset + rel;
                          const mv = readValueAt(slice.active, rel, dataType, byteOrder);
                          const cv = readValueAt(slice.compare, rel, dataType, byteOrder);
                          if (mv === null) return <td key={ci} className="wh-cell" />;
                          const diff = cv !== null ? mv - cv : 0;
                          const mapHit =
                            maps.find((m) => {
                              if (m.source === 'scanner') return false;
                              const len = m.rows * m.cols * dataTypeByteSize(m.data_type);
                              return addr >= m.address && addr < m.address + len;
                            }) ??
                            maps.find((m) => {
                              const len = m.rows * m.cols * dataTypeByteSize(m.data_type);
                              return addr >= m.address && addr < m.address + len;
                            });
                          const isSel =
                            selRange !== null && addr >= selRange.start && addr < selRange.end;

                          let cls = 'wh-cell';
                          if (mapHit) {
                            cls += mapHit.source === 'scanner' ? ' in-map in-map-potential' : ' in-map in-map-user';
                            if (addr === mapHit.address) cls += ' in-map-start';
                          }
                          if (Math.abs(diff) > 1e-6) cls += diff > 0 ? ' diff-up' : ' diff-dn';
                          if (isSel) cls += ' selected';

                          return (
                            <td
                              key={ci}
                              className={cls}
                              title={
                                `0x${addr.toString(16).toUpperCase()}: ${mv}` +
                                (cv !== null ? ` | Сравн.: ${cv} (Δ ${diff > 0 ? '+' : ''}${diff})` : '') +
                                (mapHit ? ` | [${mapHit.name}] — двойной клик открыть окно карты` : '')
                              }
                              onMouseDown={(ev) => {
                                hexBodyRef.current?.focus();
                                lastMouseYRef.current = ev.clientY;
                                if (ev.shiftKey && selStart !== null) {
                                  setSelEnd(addr);
                                } else {
                                  setSelStart(addr);
                                  setSelEnd(addr);
                                }
                                setDragging(true);
                                if (mapHit) onPreviewMap(mapHit);
                              }}
                              onMouseEnter={() => {
                                if (dragging) setSelEnd(addr);
                              }}
                              onDoubleClick={() => {
                                if (mapHit) {
                                  onOpenMapWindow(mapHit);
                                } else if (win.versionId !== 'ori') {
                                  setEditingAddr(addr);
                                  setEditTxt(
                                    radix === 'hex' && dataType !== 'f32'
                                      ? Math.round(mv).toString(16).toUpperCase()
                                      : radix === 'bin' && dataType !== 'f32'
                                      ? (Math.round(mv) >>> 0).toString(2)
                                      : String(mv)
                                  );
                                }
                              }}
                            >
                              {editingAddr === addr ? (
                                <input
                                  autoFocus
                                  className="cell-inline-input"
                                  value={editTxt}
                                  onChange={(e) => setEditTxt(e.target.value)}
                                  onBlur={submitCell}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') void submitCell();
                                    if (e.key === 'Escape') setEditingAddr(null);
                                  }}
                                />
                              ) : (
                                formatCell(mv, cv)
                              )}
                            </td>
                          );
                        })}
                        {(() => {
                          // Right-edge row mini-diff bar (WinOLS Text Compare overview bar)
                          let upCnt = 0;
                          let dnCnt = 0;
                          for (let c = 0; c < cols; c++) {
                            const rOff = rowRel + c * elemSize;
                            const aV = readValueAt(slice.active, rOff, dataType, byteOrder);
                            const bV = readValueAt(slice.compare, rOff, dataType, byteOrder);
                            if (aV !== null && bV !== null && Math.abs(aV - bV) > 1e-6) {
                              if (aV > bV) upCnt++;
                              else dnCnt++;
                            }
                          }
                          const modTotal = upCnt + dnCnt;
                          const pctW = Math.min(100, Math.round((modTotal / Math.max(1, cols)) * 100));
                          const barColor = upCnt >= dnCnt ? '#ef4444' : '#38bdf8';
                          return (
                            <td
                              style={{ padding: '1px 3px', width: 34, background: '#05080d' }}
                              title={
                                modTotal > 0
                                  ? `Отличий в строке: ${modTotal}/${cols} (↑${upCnt} ↓${dnCnt})`
                                  : 'Строка идентична эталону'
                              }
                            >
                              {modTotal > 0 ? (
                                <div style={{ height: 8, width: `${Math.max(18, pctW)}%`, background: barColor, borderRadius: 1 }} />
                              ) : (
                                <div style={{ height: 2, width: '100%', background: '#14532d', opacity: 0.45 }} />
                              )}
                            </td>
                          );
                        })()}
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
          <input
            type="range"
            min={0}
            max={Math.max(0, totalSize - rowsVisible * rowStride)}
            step={rowStride}
            value={Math.min(effectiveOffset, Math.max(0, totalSize - rowsVisible * rowStride))}
            onChange={(e) => onChangeOffset(win.id, Number(e.target.value))}
            className="hex-vscroll"
          />
        </div>
      )}

      {win.subView === '2d' && (
        <div
          className="winols-osc-stage"
          onWheel={(e) => {
            const step = Math.round((e.deltaY > 0 ? 0.25 : -0.25) * samples2d) * elemSize;
            const next = Math.max(0, Math.min(Math.max(0, totalSize - fetchBytes), effectiveOffset + step));
            onChangeOffset(win.id, next);
          }}
        >
          <canvas ref={canvasRef} className="winols-osc-canvas" />
          {/* Iconic WinOLS Red Potential/Known Map Frames with Top Red Description Tag! */}
          {visible2dMapFrames.map(({ map: m, leftPct, widthPct }) => (
            <div
              key={m.id}
              className="winols-red-map-frame"
              style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
              onClick={() => onPreviewMap(m)}
              onDoubleClick={() => onOpenMapWindow(m)}
              title={`Клик — предпросмотр 3D, Двойной клик — открыть окно карты «${m.name}»`}
            >
              <div
                className="winols-red-map-tag"
                onClick={(ev) => {
                  ev.stopPropagation();
                  onOpenMapWindow(m);
                }}
              >
                Карта &quot;{m.name}&quot;, {m.cols}×{m.rows} ({dataTypeByteSize(m.data_type) * 8} Bit)
              </div>
            </div>
          ))}
          <input
            type="range"
            min={0}
            max={Math.max(0, totalSize - fetchBytes)}
            step={elemSize * 16}
            value={Math.min(effectiveOffset, Math.max(0, totalSize - fetchBytes))}
            onChange={(e) => onChangeOffset(win.id, Number(e.target.value))}
            className="winols-osc-hscroll"
          />
          {/* WinOLS Full-Firmware Overview Minimap Bar (0x00000 .. EOF) */}
          <div
            className="winols-overview-bar"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
              onChangeOffset(win.id, Math.floor(ratio * Math.max(0, totalSize - fetchBytes)));
            }}
            title="Обзорная карта всей прошивки (зелёные штрихи — карты, голубая рамка — текущее окно) — кликните для быстрого перехода"
          >
            {maps.map((m) => (
              <div
                key={m.id}
                className="ov-map-tick"
                style={{
                  left: `${(m.address / Math.max(1, totalSize)) * 100}%`,
                  width: `${Math.max(0.35, ((m.rows * m.cols * 2) / Math.max(1, totalSize)) * 100)}%`,
                }}
              />
            ))}
            <div
              className="ov-viewport-box"
              style={{
                left: `${(effectiveOffset / Math.max(1, totalSize)) * 100}%`,
                width: `${Math.max(1.2, (fetchBytes / Math.max(1, totalSize)) * 100)}%`,
              }}
            />
          </div>
        </div>
      )}

      {win.subView === '3d' && (
        <Surface3D
          physMatrix={hex3dMatrix}
          oriMatrix={hex3dMatrix}
          xValues={Array.from({ length: cols }, (_, i) => i)}
          yValues={Array.from({ length: 12 }, (_, i) => i)}
          xLabel="Col"
          yLabel="Row"
          zLabel="Raw Value"
          showOriWireframe={false}
        />
      )}
    </div>
  );
};

/* ============================================================================
 * Main WinOLS Multi-Window (MDI) Desktop Manager
 * ============================================================================ */
export const MdiDesktopWorkspace: React.FC<MdiDesktopWorkspaceProps> = ({
  activeProject,
  allProjects,
  maps,
  selectedMapId,
  cursorAddress,
  onChangeCursor,
  dataType,
  byteOrder,
  onChangeDataType,
  onChangeByteOrder,
  onOpenMapInMdiRef,
  onOpenHexInMdiRef,
  onEditMapProperties,
  onCreatedMap,
  onMutated,
  onReloadProject,
  refreshTrigger,
}) => {
  const desktopRef = useRef<HTMLDivElement | null>(null);
  const secondFwFileRef = useRef<HTMLInputElement | null>(null);
  const nextZRef = useRef<number>(20);
  const initializedRef = useRef<boolean>(false);

  const [windows, setWindows] = useState<MdiWindowState[]>([]);
  const [activeWinId, setActiveWinId] = useState<string | null>(null);
  const [connectWindows, setConnectWindows] = useState<boolean>(true);
  const [compareShift, setCompareShift] = useState<number>(0);
  const [phosphorTheme, setPhosphorTheme] = useState<boolean>(true);
  const [clipboardAddr, setClipboardAddr] = useState<number | null>(null);
  const [previewMapId, setPreviewMapId] = useState<string | null>(selectedMapId);
  const [previewPayload, setPreviewPayload] = useState<MapDataPayload | null>(null);
  const [diffSummary, setDiffSummary] = useState<CompareSummaryResponse | null>(null);

  const dragStateRef = useRef<{
    winId: string;
    mode: 'move' | 'resize';
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
  } | null>(null);

  // Initialize default multi-window layout ONCE so switching projects/versions keeps all open map windows alive!
  useEffect(() => {
    if (initializedRef.current) {
      // Drop windows whose project was deleted, but keep all open maps/hexdumps from other firmwares!
      const validIds = new Set(allProjects.map((p) => p.id));
      setWindows((prev) => prev.filter((w) => validIds.has(w.projectId)));
      return;
    }
    initializedRef.current = true;
    const first3dMap =
      maps.find((m) => m.id === selectedMapId) ||
      maps.find((m) => m.dimensions === 3) ||
      maps[0] ||
      null;
    const initAddr = first3dMap ? Math.max(0, first3dMap.address - 64) : 0x60000;
    const activeVer =
      activeProject.versions.find((v) => v.id === activeProject.active_version_id) ||
      activeProject.versions[0];

    const deskW = desktopRef.current?.clientWidth || 1180;
    const deskH = Math.max(480, (desktopRef.current?.clientHeight || 680) - 32);
    const leftW = Math.max(520, Math.floor(deskW * 0.61));
    const rightW = Math.max(300, deskW - leftW - 20);
    const topH = Math.floor((deskH - 16) * 0.52);
    const botH = deskH - topH - 16;

    const initialWins: MdiWindowState[] = [
      {
        id: `hex_${activeProject.id}_${activeProject.active_version_id}`,
        kind: 'hexdump',
        title: `${activeProject.name.slice(0, 28)} (${activeVer?.name || 'MOD'}): Hexdump`,
        projectId: activeProject.id,
        versionId: activeProject.active_version_id,
        x: 6,
        y: topH + 10,
        width: leftW,
        height: botH,
        zIndex: 11,
        minimized: false,
        maximized: false,
        subView: '2d',
        localOffset: initAddr,
      },
    ];

    if (first3dMap) {
      setPreviewMapId(first3dMap.id);
      initialWins.push({
        id: `map_${activeProject.id}_${activeProject.active_version_id}_${first3dMap.id}`,
        kind: 'map',
        title: `[${activeProject.name.slice(0, 16)}] ${first3dMap.name} (${first3dMap.cols}×${first3dMap.rows})`,
        projectId: activeProject.id,
        versionId: activeProject.active_version_id,
        mapId: first3dMap.id,
        mapDefSnapshot: first3dMap,
        x: 6,
        y: 6,
        width: leftW,
        height: topH,
        zIndex: 13,
        minimized: false,
        maximized: false,
        subView: 'text',
        localOffset: first3dMap.address,
      });
      initialWins.push({
        id: 'tool_preview3d',
        kind: 'preview3d',
        title: `3D Предпросмотр: ${first3dMap.name}`,
        projectId: activeProject.id,
        versionId: activeProject.active_version_id,
        mapId: first3dMap.id,
        x: leftW + 12,
        y: 6,
        width: rightW,
        height: topH,
        zIndex: 12,
        minimized: false,
        maximized: false,
        subView: '3d',
        localOffset: first3dMap.address,
      });
      initialWins.push({
        id: 'tool_differences',
        kind: 'differences',
        title: 'Разницы между прошивками (U)',
        projectId: activeProject.id,
        versionId: 'ori',
        x: leftW + 12,
        y: topH + 10,
        width: rightW,
        height: botH,
        zIndex: 12,
        minimized: false,
        maximized: false,
        subView: 'text',
        localOffset: initAddr,
      });
    }

    setWindows(initialWins);
    setActiveWinId(initialWins[1]?.id || initialWins[0].id);
  }, [activeProject.id, activeProject.active_version_id]);

  // Load 3D preview payload whenever previewMapId changes
  useEffect(() => {
    const pid = activeProject.id;
    const mid = previewMapId || selectedMapId;
    if (!mid) return;
    let cancelled = false;
    api
      .getMapData(pid, mid, activeProject.active_version_id)
      .then((res) => {
        if (!cancelled) setPreviewPayload(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeProject.id, activeProject.active_version_id, previewMapId, selectedMapId, refreshTrigger]);

  const bringToFront = useCallback((winId: string) => {
    nextZRef.current += 1;
    const z = nextZRef.current;
    setActiveWinId(winId);
    setWindows((prev) =>
      prev.map((w) => (w.id === winId ? { ...w, zIndex: z, minimized: false } : w))
    );
  }, []);

  const openMapWindow = useCallback(
    (m: MapDefinition, overrideProjId?: string, overrideVerId?: string) => {
      setPreviewMapId(m.id);
      nextZRef.current += 1;
      const z = nextZRef.current;
      const targetProjId = overrideProjId || activeProject.id;
      const targetProj = allProjects.find((p) => p.id === targetProjId) || activeProject;
      const targetVerId = overrideVerId || targetProj.active_version_id;
      const winId = `map_${targetProjId}_${targetVerId}_${m.id}`;
      const verLabel =
        targetProj.versions.find((v) => v.id === targetVerId)?.name || targetVerId;
      const shortProj = targetProj.name.slice(0, 16);
      setWindows((prev) => {
        const existing = prev.find((w) => w.id === winId);
        if (existing) {
          return prev.map((w) =>
            w.id === winId ? { ...w, zIndex: z, minimized: false, mapDefSnapshot: m } : w
          );
        }
        const offsetCascade = (prev.length % 8) * 28;
        return [
          ...prev,
          {
            id: winId,
            kind: 'map',
            title: `[${shortProj} • ${verLabel.slice(0, 14)}] ${m.name} (${m.cols}×${m.rows})`,
            projectId: targetProjId,
            versionId: targetVerId,
            mapId: m.id,
            mapDefSnapshot: m,
            x: 24 + offsetCascade,
            y: 16 + offsetCascade,
            width: 660,
            height: m.rows === 1 ? 250 : 350,
            zIndex: z,
            minimized: false,
            maximized: false,
            subView: 'text',
            localOffset: m.address,
          },
        ];
      });
      setActiveWinId(winId);
    },
    [activeProject, allProjects]
  );

  const openHexWindow = useCallback(
    (projId: string, verId: string, label: string, subView: MdiSubView = 'text') => {
      nextZRef.current += 1;
      const z = nextZRef.current;
      const winId = `hex_${projId}_${verId}`;
      setWindows((prev) => {
        const existing = prev.find((w) => w.id === winId);
        if (existing) {
          return prev.map((w) => (w.id === winId ? { ...w, zIndex: z, minimized: false } : w));
        }
        return [
          ...prev,
          {
            id: winId,
            kind: 'hexdump',
            title: label,
            projectId: projId,
            versionId: verId,
            x: 60 + (prev.length % 5) * 30,
            y: 40 + (prev.length % 5) * 30,
            width: 620,
            height: 440,
            zIndex: z,
            minimized: false,
            maximized: false,
            subView,
            localOffset: cursorAddress,
          },
        ];
      });
      setActiveWinId(winId);
    },
    [cursorAddress]
  );

  useEffect(() => {
    onOpenMapInMdiRef.current = openMapWindow;
    onOpenHexInMdiRef.current = openHexWindow;
  }, [openMapWindow, openHexWindow, onOpenMapInMdiRef, onOpenHexInMdiRef]);

  // Open Two Firmware Windows Side-by-Side + Differences Window in 1 click!
  const openSideBySideTwoFirmwares = (secondProjId: string, secondVerId: string, secondLabel: string) => {
    const deskW = desktopRef.current?.clientWidth || 1200;
    const deskH = (desktopRef.current?.clientHeight || 720) - 34;
    const activeVer =
      activeProject.versions.find((v) => v.id === activeProject.active_version_id) ||
      activeProject.versions[0];

    const wLeftId = `hex_${activeProject.id}_${activeProject.active_version_id}`;
    const wRightId = `hex_${secondProjId}_${secondVerId}`;
    nextZRef.current += 4;
    const baseZ = nextZRef.current;

    const halfW = Math.max(380, Math.floor((deskW - 290) / 2));

    setConnectWindows(true);
    setWindows((prev) => {
      const kept = prev.filter(
        (w) => w.id !== wLeftId && w.id !== wRightId && w.id !== 'tool_differences'
      );
      return [
        ...kept,
        {
          id: wLeftId,
          kind: 'hexdump',
          title: `Окно 1: ${activeVer?.name || 'MOD'} — Hexdump`,
          projectId: activeProject.id,
          versionId: activeProject.active_version_id,
          x: 6,
          y: 6,
          width: halfW,
          height: deskH - 12,
          zIndex: baseZ - 2,
          minimized: false,
          maximized: false,
          subView: 'text',
          localOffset: cursorAddress,
        },
        {
          id: wRightId,
          kind: 'hexdump',
          title: `Окно 2: ${secondLabel} — Hexdump`,
          projectId: secondProjId,
          versionId: secondVerId,
          x: halfW + 10,
          y: 6,
          width: halfW,
          height: deskH - 12,
          zIndex: baseZ - 1,
          minimized: false,
          maximized: false,
          subView: 'text',
          localOffset: cursorAddress,
        },
        {
          id: 'tool_differences',
          kind: 'differences',
          title: 'Разницы между окнами (Differences)',
          projectId: secondProjId,
          versionId: secondVerId,
          x: halfW * 2 + 16,
          y: 6,
          width: Math.max(265, deskW - halfW * 2 - 22),
          height: deskH - 12,
          zIndex: baseZ,
          minimized: false,
          maximized: false,
          subView: 'text',
          localOffset: cursorAddress,
        },
      ];
    });
    setActiveWinId(wLeftId);
  };

  // Auto-tile visible windows (Vertical Side-by-Side / Horizontal Top-Bottom / Cascade)
  const arrangeWindows = (mode: 'tile_v' | 'tile_h' | 'cascade') => {
    const deskW = desktopRef.current?.clientWidth || 1200;
    const deskH = (desktopRef.current?.clientHeight || 720) - 34;
    setWindows((prev) => {
      const vis = prev.filter((w) => !w.minimized);
      if (vis.length === 0) return prev;
      return prev.map((w) => {
        const idx = vis.findIndex((v) => v.id === w.id);
        if (idx === -1) return w;
        if (mode === 'tile_v') {
          const colW = Math.floor((deskW - 8) / vis.length);
          return {
            ...w,
            maximized: false,
            x: 4 + idx * colW,
            y: 4,
            width: colW - 4,
            height: deskH - 8,
          };
        }
        if (mode === 'tile_h') {
          const rowH = Math.floor((deskH - 8) / vis.length);
          return {
            ...w,
            maximized: false,
            x: 4,
            y: 4 + idx * rowH,
            width: deskW - 8,
            height: rowH - 4,
          };
        }
        return {
          ...w,
          maximized: false,
          x: 18 + idx * 32,
          y: 16 + idx * 28,
          width: Math.min(760, deskW - 90),
          height: Math.min(460, deskH - 90),
          zIndex: 10 + idx,
        };
      });
    });
  };

  // Fetch live differences whenever a Differences window or 2 Hexdump windows are open
  const hexWindows = useMemo(() => windows.filter((w) => w.kind === 'hexdump'), [windows]);
  const diffWindow = useMemo(() => windows.find((w) => w.kind === 'differences'), [windows]);

  useEffect(() => {
    const secondHex =
      hexWindows.find(
        (w) =>
          w.projectId !== activeProject.id || w.versionId !== activeProject.active_version_id
      ) || diffWindow;
    const cmpProj =
      secondHex && secondHex.projectId !== activeProject.id ? secondHex.projectId : null;
    const cmpVer = secondHex ? secondHex.versionId : 'ori';
    let cancelled = false;
    api
      .getCompareSummary(
        activeProject.id,
        cmpVer,
        cmpProj,
        compareShift,
        dataType,
        byteOrder
      )
      .then((res) => {
        if (!cancelled) setDiffSummary(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [
    activeProject.id,
    activeProject.active_version_id,
    hexWindows,
    diffWindow,
    compareShift,
    dataType,
    byteOrder,
    refreshTrigger,
  ]);

  // Drag & resize mouse handlers
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const st = dragStateRef.current;
      if (!st) return;
      const dx = e.clientX - st.startX;
      const dy = e.clientY - st.startY;
      setWindows((prev) =>
        prev.map((w) => {
          if (w.id !== st.winId) return w;
          if (st.mode === 'move') {
            return {
              ...w,
              x: Math.max(0, st.origX + dx),
              y: Math.max(0, st.origY + dy),
            };
          }
          return {
            ...w,
            width: Math.max(280, st.origW + dx),
            height: Math.max(190, st.origH + dy),
          };
        })
      );
    };
    const onUp = () => {
      dragStateRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  // Clamp MDI windows inside viewport on screen/window resize + 2x Ctrl+2 Connect Windows hotkey
  const lastCtrl2Ref = useRef<number>(0);
  useEffect(() => {
    const desk = desktopRef.current;
    if (!desk) return;
    const obs = new ResizeObserver(() => {
      const maxW = Math.max(360, desk.clientWidth);
      const maxH = Math.max(260, desk.clientHeight - 30);
      setWindows((prev) =>
        prev.map((w) => ({
          ...w,
          x: Math.max(0, Math.min(w.x, Math.max(0, maxW - 140))),
          y: Math.max(0, Math.min(w.y, Math.max(0, maxH - 60))),
        }))
      );
    });
    obs.observe(desk);

    const onKey = (ev: KeyboardEvent) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === '2') {
        ev.preventDefault();
        const now = Date.now();
        if (now - lastCtrl2Ref.current < 600) {
          setConnectWindows((prev) => !prev);
          lastCtrl2Ref.current = 0;
        } else {
          lastCtrl2Ref.current = now;
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      obs.disconnect();
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const handleCopyBetweenWindows = async (
    srcProjId: string,
    srcVerId: string,
    dstProjId: string,
    dstVerId: string,
    startAddr: number,
    endAddr: number
  ) => {
    if (dstProjId !== activeProject.id) return;
    if (dstVerId !== activeProject.active_version_id) {
      await api.switchVersion(activeProject.id, dstVerId);
    }
    await api.applyComparePatch(activeProject.id, {
      compare_project_id: srcProjId === activeProject.id ? null : srcProjId,
      compare_version_id: srcVerId,
      compare_offset: compareShift,
      start_address: startAddr,
      end_address: endAddr,
      mode: 'copy_b_to_a',
      data_type: dataType,
      byte_order: byteOrder,
    });
    await onMutated();
  };

  const handleUploadSecondFirmwareIntoWindow = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try {
      const prevWorkingId =
        activeProject.active_version_id !== 'ori'
          ? activeProject.active_version_id
          : activeProject.versions.find((v) => v.id !== 'ori')?.id || 'ori';
      const ver = await api.createVersion(
        activeProject.id,
        f.name,
        'Открыта во 2-м окне для сравнения',
        'ori',
        f
      );
      if (prevWorkingId !== ver.id) {
        await api.switchVersion(activeProject.id, prevWorkingId);
      }
      await onReloadProject();
      openSideBySideTwoFirmwares(activeProject.id, ver.id, ver.name);
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    }
  };

  const applyZoneFix = async (
    startAddr: number,
    endAddr: number,
    mode: ComparePatchMode,
    cmpProjId: string | null,
    cmpVerId: string
  ) => {
    if (activeProject.active_version_id === 'ori') {
      const editable = activeProject.versions.find((v) => v.id !== 'ori');
      if (!editable) return;
      await api.switchVersion(activeProject.id, editable.id);
      await onReloadProject();
    }
    try {
      await api.applyComparePatch(activeProject.id, {
        compare_project_id: cmpProjId,
        compare_version_id: cmpVerId,
        compare_offset: compareShift,
        start_address: startAddr,
        end_address: endAddr,
        mode,
        data_type: dataType,
        byte_order: byteOrder,
      });
      await onMutated();
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="mdi-root">
      <input
        ref={secondFwFileRef}
        type="file"
        accept=".bin,.ori,.mod,.hex,.ihx,.s19,.srec"
        style={{ display: 'none' }}
        onChange={handleUploadSecondFirmwareIntoWindow}
      />

      {/* Classic WinOLS Icon & Window Management Ribbon */}
      <div className="winols-ribbon">
        <div className="toolbar-group">
          {(
            [
              ['8', 'u8', 'i8'],
              ['16', 'u16', 'i16'],
              ['32', 'u32', 'i32'],
              ['Fl', 'f32', 'f32'],
            ] as const
          ).map(([lbl, uDt, iDt]) => {
            const isSigned = dataType === 'i8' || dataType === 'i16' || dataType === 'i32';
            const isAct = dataType === uDt || dataType === iDt;
            return (
              <button
                key={lbl}
                className={`mdi-tiny-btn ${isAct ? 'active' : ''}`}
                onClick={() => onChangeDataType(isSigned ? iDt : uDt)}
                title={`${lbl}-bit формат данных`}
              >
                {lbl === 'Fl' ? 'Float' : `${lbl} Bit`}
              </button>
            );
          })}
          <button
            className="mdi-tiny-btn active"
            onClick={() => onChangeByteOrder(byteOrder === 'lohi' ? 'hilo' : 'lohi')}
            title="Порядок байт LoHi (Little-Endian) ⇄ HiLo (Big-Endian)"
          >
            {byteOrder === 'lohi' ? 'LoHi' : 'HiLo'}
          </button>
          <button
            className={`mdi-tiny-btn ${
              dataType === 'i8' || dataType === 'i16' || dataType === 'i32' ? 'active' : ''
            }`}
            disabled={dataType === 'f32'}
            onClick={() => {
              const toggleMap: Record<DataType, DataType> = {
                u8: 'i8',
                i8: 'u8',
                u16: 'i16',
                i16: 'u16',
                u32: 'i32',
                i32: 'u32',
                f32: 'f32',
              };
              onChangeDataType(toggleMap[dataType]);
            }}
            title="+/- — переключить знаковый (Signed) / беззнаковый (Unsigned) режим"
          >
            +/−
          </button>
          <span className="mdi-sep" />

          <button
            className="btn-accent-mini"
            onClick={() => {
              const cmpVer =
                activeProject.versions.find(
                  (v) => v.id === 'ori' && activeProject.active_version_id !== 'ori'
                ) ||
                activeProject.versions.find((v) => v.id !== activeProject.active_version_id) ||
                activeProject.versions[0];
              openSideBySideTwoFirmwares(
                activeProject.id,
                cmpVer?.id || 'ori',
                cmpVer?.name || 'ORI'
              );
            }}
            title="Открыть две прошивки (Рабочую и ORI/Донора) в двух синхронных окнах рядом + окно разниц"
          >
            ◫ 2 прошивки в окнах (MOD ‖ ORI)
          </button>

          <button
            className="mdi-tiny-btn"
            onClick={() => secondFwFileRef.current?.click()}
            title="Загрузить внешний файл прошивки во второе окно для сравнения и переноса карт"
          >
            📂 Открыть 2-й файл в окне...
          </button>
          {clipboardAddr !== null && (
            <span className="mdi-mono-lbl" style={{ color: '#fde047' }}>
              📋 Буфер: 0x{clipboardAddr.toString(16).toUpperCase()}
            </span>
          )}
        </div>

        <div className="toolbar-group">
          <label className="mdi-sync-lbl" title="Синхронная прокрутка и подсветка отличий между окнами прошивок">
            <input
              type="checkbox"
              checked={connectWindows}
              onChange={(e) => setConnectWindows(e.target.checked)}
            />
            <span>🔗 Связать окна</span>
          </label>
          <input
            type="number"
            step={2}
            value={compareShift}
            onChange={(e) => setCompareShift(Number(e.target.value) || 0)}
            className="mdi-tiny-input"
            style={{ width: 58 }}
            title="Сдвиг адреса между окнами прошивок (в байтах)"
          />
          <span className="mdi-sep" />

          <button className="mdi-tiny-btn" onClick={() => arrangeWindows('tile_v')} title="Окна рядом по вертикали">
            ◫ Рядом
          </button>
          <button className="mdi-tiny-btn" onClick={() => arrangeWindows('tile_h')} title="Окна друг над другом">
            ⊟ Стопкой
          </button>
          <button className="mdi-tiny-btn" onClick={() => arrangeWindows('cascade')} title="Окна каскадом">
            ❐ Каскад
          </button>
          <button
            className="mdi-tiny-btn danger"
            onClick={() => setWindows([])}
            title="Закрыть все открытые окна на рабочем столе"
          >
            ✕ Все ({windows.length})
          </button>

          <button
            className="mdi-tiny-btn"
            onClick={() => {
              nextZRef.current += 1;
              const z = nextZRef.current;
              setWindows((prev) => {
                if (prev.some((w) => w.id === 'tool_differences')) {
                  return prev.map((w) =>
                    w.id === 'tool_differences' ? { ...w, minimized: false, zIndex: z } : w
                  );
                }
                return [
                  ...prev,
                  {
                    id: 'tool_differences',
                    kind: 'differences',
                    title: 'Разницы между прошивками (U)',
                    projectId: activeProject.id,
                    versionId: 'ori',
                    x: 780,
                    y: 360,
                    width: 410,
                    height: 340,
                    zIndex: z,
                    minimized: false,
                    maximized: false,
                    subView: 'text',
                    localOffset: cursorAddress,
                  },
                ];
              });
            }}
          >
            Δ Разницы ({diffSummary?.zones_count ?? 0})
          </button>

          <button
            className="mdi-tiny-btn"
            onClick={() => {
              nextZRef.current += 1;
              const z = nextZRef.current;
              setWindows((prev) => {
                if (prev.some((w) => w.id === 'tool_preview3d')) {
                  return prev.map((w) =>
                    w.id === 'tool_preview3d' ? { ...w, minimized: false, zIndex: z } : w
                  );
                }
                return [
                  ...prev,
                  {
                    id: 'tool_preview3d',
                    kind: 'preview3d',
                    title: '3D Предпросмотр (Preview)',
                    projectId: activeProject.id,
                    versionId: activeProject.active_version_id,
                    x: 764,
                    y: 10,
                    width: 420,
                    height: 330,
                    zIndex: z,
                    minimized: false,
                    maximized: false,
                    subView: '3d',
                    localOffset: cursorAddress,
                  },
                ];
              });
            }}
          >
            👁 3D Окно
          </button>

          <button
            className={`mdi-tiny-btn ${phosphorTheme ? 'active' : ''}`}
            onClick={() => setPhosphorTheme((p) => !p)}
            title="Переключить классическую зелёно-чёрную палитру WinOLS / современный Heatmap"
          >
            {phosphorTheme ? '🟢 Стиль WinOLS' : '🌈 Heatmap'}
          </button>
        </div>
      </div>

      {/* MDI Multi-Window Surface */}
      <div ref={desktopRef} className="mdi-desktop-surface">
        {windows.map((win) => {
          if (win.minimized) return null;
          const isFocused = win.id === activeWinId;
          const style: React.CSSProperties = win.maximized
            ? { left: 0, top: 0, width: '100%', height: 'calc(100% - 30px)', zIndex: win.zIndex + 100 }
            : { left: win.x, top: win.y, width: win.width, height: win.height, zIndex: win.zIndex };

          const mapObj = win.mapId
            ? (win.projectId === activeProject.id
                ? maps.find((m) => m.id === win.mapId)
                : null) ??
              win.mapDefSnapshot ??
              null
            : null;
          const projObj = allProjects.find((p) => p.id === win.projectId) || activeProject;
          const partnerHex =
            hexWindows.find((h) => h.id !== win.id) ||
            (win.versionId !== 'ori'
              ? {
                  ...win,
                  id: 'implicit_ori',
                  projectId: win.projectId,
                  versionId: 'ori',
                  title: 'ORI',
                }
              : null);

          return (
            <div
              key={win.id}
              className={`mdi-window ${isFocused ? 'focused' : ''}`}
              style={style}
              onMouseDown={() => bringToFront(win.id)}
            >
              {/* Classic WinOLS MDI Title Bar */}
              <div
                className="mdi-titlebar"
                onMouseDown={(e) => {
                  if (win.maximized) return;
                  if ((e.target as HTMLElement).closest('.mdi-win-btns')) return;
                  bringToFront(win.id);
                  dragStateRef.current = {
                    winId: win.id,
                    mode: 'move',
                    startX: e.clientX,
                    startY: e.clientY,
                    origX: win.x,
                    origY: win.y,
                    origW: win.width,
                    origH: win.height,
                  };
                }}
                onDoubleClick={() =>
                  setWindows((prev) =>
                    prev.map((w) => (w.id === win.id ? { ...w, maximized: !w.maximized } : w))
                  )
                }
              >
                <span className="mdi-win-title">
                  {win.kind === 'hexdump'
                    ? '▤ '
                    : win.kind === 'map'
                    ? '📈 '
                    : win.kind === 'differences'
                    ? '⇄ '
                    : '🧊 '}
                  {win.title}
                </span>
                <div className="mdi-win-btns">
                  <button
                    title="Свернуть в нижнюю панель окон"
                    onClick={() =>
                      setWindows((prev) =>
                        prev.map((w) => (w.id === win.id ? { ...w, minimized: true } : w))
                      )
                    }
                  >
                    —
                  </button>
                  <button
                    title="Развернуть / Восстановить"
                    onClick={() =>
                      setWindows((prev) =>
                        prev.map((w) => (w.id === win.id ? { ...w, maximized: !w.maximized } : w))
                      )
                    }
                  >
                    □
                  </button>
                  <button
                    className="close"
                    title="Закрыть окно"
                    onClick={() => setWindows((prev) => prev.filter((w) => w.id !== win.id))}
                  >
                    ✕
                  </button>
                </div>
              </div>

              {/* Window Content Area */}
              <div className="mdi-content-box">
                {win.kind === 'map' && mapObj && (
                  <MdiMapWindowBody
                    win={win}
                    mapDef={mapObj}
                    phosphorTheme={phosphorTheme}
                    clipboardAddress={clipboardAddr}
                    onEditProperties={onEditMapProperties}
                    onOpenVersionCopy={(m, verId) => openMapWindow(m, win.projectId, verId)}
                    onQuickUpdateDef={async (upd) => {
                      const saved = await api.updateMapDef(win.projectId, upd.id, upd);
                      setWindows((prev) =>
                        prev.map((w) =>
                          w.id === win.id
                            ? {
                                ...w,
                                mapDefSnapshot: saved,
                                title: w.title.replace(/\(\d+×\d+\)$/, `(${saved.cols}×${saved.rows})`),
                              }
                            : w
                        )
                      );
                      if (win.projectId === activeProject.id) {
                        await onReloadProject();
                      }
                    }}
                    onJumpHex={(addr) => {
                      onChangeCursor(addr);
                      const firstHex = hexWindows[0];
                      if (firstHex) {
                        bringToFront(firstHex.id);
                      } else {
                        openHexWindow(
                          activeProject.id,
                          activeProject.active_version_id,
                          `${activeProject.name.slice(0, 24)}: Hexdump`,
                          '2d'
                        );
                      }
                    }}
                    onMutated={onMutated}
                    refreshTrigger={refreshTrigger}
                  />
                )}

                {win.kind === 'hexdump' && (
                  <MdiHexdumpWindowBody
                    win={win}
                    partnerWin={partnerHex}
                    connectWindows={connectWindows}
                    compareShift={compareShift}
                    phosphorTheme={phosphorTheme}
                    totalSize={projObj.ecu_info.file_size}
                    sharedOffset={cursorAddress}
                    onChangeOffset={(wid, nextOff) => {
                      if (connectWindows) {
                        onChangeCursor(nextOff);
                      } else {
                        setWindows((prev) =>
                          prev.map((w) => (w.id === wid ? { ...w, localOffset: nextOff } : w))
                        );
                      }
                    }}
                    dataType={dataType}
                    byteOrder={byteOrder}
                    maps={maps}
                    onOpenMapWindow={(m) => openMapWindow(m, win.projectId, win.versionId)}
                    onPreviewMap={(m) => setPreviewMapId(m.id)}
                    onCopyAddressToClipboard={(addr) => setClipboardAddr(addr)}
                    onCopyRangeToPartner={handleCopyBetweenWindows}
                    onCreatedMap={(m) => {
                      onCreatedMap(m);
                      openMapWindow(m);
                    }}
                    onMutated={onMutated}
                    refreshTrigger={refreshTrigger}
                  />
                )}

                {win.kind === 'preview3d' && (
                  <div className="mdi-inner-wrap">
                    {previewPayload ? (
                      <Surface3D
                        physMatrix={previewPayload.phys_matrix}
                        oriMatrix={previewPayload.ori_phys_matrix}
                        xValues={previewPayload.x_values}
                        yValues={previewPayload.y_values}
                        xLabel={`${previewPayload.map_def.x_axis.name} (${previewPayload.map_def.x_axis.unit})`}
                        yLabel={`${previewPayload.map_def.y_axis.name} (${previewPayload.map_def.y_axis.unit})`}
                        zLabel={`${previewPayload.map_def.name} (${previewPayload.map_def.unit})`}
                        showOriWireframe={true}
                      />
                    ) : (
                      <div className="mdi-empty">Кликните любую карту или красную рамку на 2D</div>
                    )}
                  </div>
                )}

                {win.kind === 'differences' && (
                  <div className="mdi-inner-wrap">
                    <div className="mdi-mini-bar">
                      <span className="mdi-mono-lbl">
                        Найдено зон: {diffSummary?.zones_count ?? 0} ({diffSummary?.changed_bytes ?? 0} B)
                      </span>
                      <select
                        className="select-ctrl"
                        style={{ maxWidth: 195, padding: '1px 5px', fontSize: 11 }}
                        value={`${win.projectId}::${win.versionId}`}
                        onChange={(e) => {
                          const [pId, vId] = e.target.value.split('::');
                          setWindows((prev) =>
                            prev.map((w) =>
                              w.id === win.id ? { ...w, projectId: pId, versionId: vId } : w
                            )
                          );
                        }}
                      >
                        {allProjects.map((p) => (
                          <optgroup key={p.id} label={p.name}>
                            {p.versions.map((v) => (
                              <option key={`${p.id}::${v.id}`} value={`${p.id}::${v.id}`}>
                                {v.name}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                    </div>
                    <div className="diff-zones-list" style={{ background: '#05080d' }}>
                      {(diffSummary?.zones ?? []).map((z) => {
                        const cmpProj = win.projectId === activeProject.id ? null : win.projectId;
                        return (
                          <div
                            key={z.index}
                            className="diff-zone-card"
                            onClick={() => onChangeCursor(Math.max(0, z.start - 32))}
                          >
                            <div className="dz-top">
                              <span className="mono dz-addr">
                                #{z.index} • 0x{z.start.toString(16).toUpperCase().padStart(5, '0')}
                              </span>
                              <span className="map-meta-tag">
                                {z.length}B • Δ{z.max_abs_delta}
                              </span>
                            </div>
                            <div className="dz-map">
                              {z.map_name ? (
                                <span
                                  className="dz-map-known"
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    const hit = maps.find((m) => m.id === z.map_id);
                                    if (hit) openMapWindow(hit);
                                  }}
                                >
                                  {z.map_name}
                                </span>
                              ) : (
                                <span className="dz-map-unknown">Свитч / вне карт</span>
                              )}
                            </div>
                            <div className="dz-actions" onClick={(ev) => ev.stopPropagation()}>
                              <button
                                className="mdi-tiny-btn accent"
                                onClick={() =>
                                  void applyZoneFix(
                                    z.start,
                                    z.end,
                                    'copy_b_to_a',
                                    cmpProj,
                                    win.versionId
                                  )
                                }
                              >
                                ← Взять в MOD
                              </button>
                              <button
                                className="mdi-tiny-btn"
                                onClick={() =>
                                  void applyZoneFix(
                                    z.start,
                                    z.end,
                                    'restore_ori',
                                    cmpProj,
                                    win.versionId
                                  )
                                }
                              >
                                ↺ Сток ORI
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Iconic WinOLS Bottom-Left Tabs [Text | 2d | 3d] + Resize Grip */}
              <div className="mdi-bottom-strip">
                {(win.kind === 'map' || win.kind === 'hexdump') ? (
                  <div className="winols-folder-tabs">
                    {(['text', '2d', '3d'] as MdiSubView[]).map((sv) => (
                      <button
                        key={sv}
                        className={`winols-tab ${win.subView === sv ? 'active' : ''}`}
                        onClick={() =>
                          setWindows((prev) =>
                            prev.map((w) => (w.id === win.id ? { ...w, subView: sv } : w))
                          )
                        }
                      >
                        {sv === 'text' ? 'Text' : sv}
                      </button>
                    ))}
                  </div>
                ) : (
                  <span className="mdi-mono-lbl" style={{ paddingLeft: 8 }}>
                    WinOLS Tool Window
                  </span>
                )}

                {!win.maximized && (
                  <div
                    className="mdi-resize-grip"
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      bringToFront(win.id);
                      dragStateRef.current = {
                        winId: win.id,
                        mode: 'resize',
                        startX: e.clientX,
                        startY: e.clientY,
                        origX: win.x,
                        origY: win.y,
                        origW: win.width,
                        origH: win.height,
                      };
                    }}
                  />
                )}
              </div>
            </div>
          );
        })}

        {/* Bottom MDI Taskbar for quick window switching & restoring minimized windows */}
        <div className="mdi-taskbar">
          {windows.map((w) => (
            <button
              key={w.id}
              className={`mdi-task-pill ${w.id === activeWinId && !w.minimized ? 'active' : ''} ${
                w.minimized ? 'min' : ''
              }`}
              onClick={() => bringToFront(w.id)}
            >
              {w.title.slice(0, 28)}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
