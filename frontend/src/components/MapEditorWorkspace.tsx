import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { MapDataPayload, MapDefinition, MathOpType } from '../types';
import { Surface3D } from './Surface3D';

interface MapEditorWorkspaceProps {
  projectId: string;
  activeVersionId: string;
  mapDef: MapDefinition;
  onJumpToHexAddress: (addr: number) => void;
  onEditProperties: (map: MapDefinition) => void;
  onMutated: () => void;
  refreshTrigger: number;
}

type CellViewMode = 'phys' | 'raw' | 'delta' | 'percent';

function cellHeatBg(norm: number, isModified: boolean): string {
  const t = Math.max(0, Math.min(1, norm));
  // WinOLS-style zone colors: blue (low) -> green (mid) -> amber/red (high)
  let r: number, g: number, b: number;
  if (t < 0.33) {
    const u = t / 0.33;
    r = Math.round(20 + u * 40);
    g = Math.round(40 + u * 60);
    b = Math.round(140 + u * 80);
  } else if (t < 0.66) {
    const u = (t - 0.33) / 0.33;
    r = Math.round(60 + u * 80);
    g = Math.round(100 + u * 80);
    b = Math.round(220 - u * 180);
  } else {
    const u = (t - 0.66) / 0.34;
    r = Math.round(140 + u * 115);
    g = Math.round(180 - u * 130);
    b = Math.round(40 - u * 30);
  }
  const alpha = isModified ? 0.5 : 0.28;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export const MapEditorWorkspace: React.FC<MapEditorWorkspaceProps> = ({
  projectId,
  activeVersionId,
  mapDef,
  onJumpToHexAddress,
  onEditProperties,
  onMutated,
  refreshTrigger,
}) => {
  const [payload, setPayload] = useState<MapDataPayload | null>(null);
  const [viewMode, setViewMode] = useState<CellViewMode>('phys');
  const [mathValue, setMathValue] = useState<string>('5');
  const [syncDuplicates, setSyncDuplicates] = useState<boolean>(true);
  const [showOriWireframe, setShowOriWireframe] = useState<boolean>(true);
  const [rightTab, setRightTab] = useState<'3d' | '2d_slice'>('3d');

  const [selAnchor, setSelAnchor] = useState<[number, number]>([0, 0]);
  const [selFocus, setSelFocus] = useState<[number, number]>([0, 0]);
  const [dragging, setDragging] = useState<boolean>(false);

  const [editingCell, setEditingCell] = useState<[number, number] | null>(null);
  const [editVal, setEditVal] = useState<string>('');
  const [mathBusy, setMathBusy] = useState<boolean>(false);
  const initialValuesRef = useRef<{ key: string; matrix: number[][] } | null>(null);
  const matrixScrollRef = useRef<HTMLDivElement | null>(null);
  const dragPtrRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  useEffect(() => {
    if (!dragging) return;
    const onWinUp = () => setDragging(false);
    const onWinMove = (ev: MouseEvent) => {
      dragPtrRef.current = { x: ev.clientX, y: ev.clientY };
    };
    window.addEventListener('mouseup', onWinUp);
    window.addEventListener('mousemove', onWinMove);
    const timer = window.setInterval(() => {
      const boxEl = matrixScrollRef.current;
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

  const handleMatrixKeyDown = (ev: React.KeyboardEvent<HTMLDivElement>) => {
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
    matrixScrollRef.current?.querySelector(`td[data-rc="${nr},${nc}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  // Reset selection ONLY when switching to a different map (never on refreshTrigger after edits!)
  useEffect(() => {
    setSelAnchor([0, 0]);
    setSelFocus([0, 0]);
  }, [projectId, mapDef.id]);

  useEffect(() => {
    let cancelled = false;
    const snapKey = `${projectId}::${activeVersionId}::${mapDef.id}::${mapDef.rows}x${mapDef.cols}`;
    api
      .getMapData(projectId, mapDef.id)
      .then((res) => {
        if (!cancelled) {
          setPayload(res);
          if (!initialValuesRef.current || initialValuesRef.current.key !== snapKey) {
            initialValuesRef.current = {
              key: snapKey,
              matrix: res.phys_matrix.map((row) => [...row]),
            };
          }
          const maxR = Math.max(0, res.map_def.rows - 1);
          const maxC = Math.max(0, res.map_def.cols - 1);
          setSelAnchor(([r, c]) => [Math.min(r, maxR), Math.min(c, maxC)]);
          setSelFocus(([r, c]) => [Math.min(r, maxR), Math.min(c, maxC)]);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectId, mapDef.id, mapDef.rows, mapDef.cols, activeVersionId, refreshTrigger]);

  const selBounds = useMemo(() => {
    const rMin = Math.min(selAnchor[0], selFocus[0]);
    const rMax = Math.max(selAnchor[0], selFocus[0]);
    const cMin = Math.min(selAnchor[1], selFocus[1]);
    const cMax = Math.max(selAnchor[1], selFocus[1]);
    const cells: [number, number][] = [];
    for (let r = rMin; r <= rMax; r++) {
      for (let c = cMin; c <= cMax; c++) {
        cells.push([r, c]);
      }
    }
    return { rMin, rMax, cMin, cMax, cells };
  }, [selAnchor, selFocus]);

  const selStats = useMemo(() => {
    if (!payload || selBounds.cells.length === 0) return null;
    let mn = Infinity;
    let mx = -Infinity;
    let sum = 0;
    for (const [r, c] of selBounds.cells) {
      const v = payload.phys_matrix[r]?.[c] ?? 0;
      if (v < mn) mn = v;
      if (v > mx) mx = v;
      sum += v;
    }
    return {
      rows: selBounds.rMax - selBounds.rMin + 1,
      cols: selBounds.cMax - selBounds.cMin + 1,
      count: selBounds.cells.length,
      min: mn,
      max: mx,
      avg: sum / selBounds.cells.length,
      sum,
    };
  }, [payload, selBounds]);

  const stats = useMemo(() => {
    if (!payload) return { min: 0, max: 1, maxAbsDelta: 0 };
    let min = Infinity;
    let max = -Infinity;
    let maxAbsDelta = 0;
    for (let r = 0; r < payload.phys_matrix.length; r++) {
      for (let c = 0; c < payload.phys_matrix[r].length; c++) {
        const v = payload.phys_matrix[r][c];
        const d = Math.abs(payload.delta_matrix[r][c]);
        if (v < min) min = v;
        if (v > max) max = v;
        if (d > maxAbsDelta) maxAbsDelta = d;
      }
    }
    return { min, max: Math.max(min + 1e-6, max), maxAbsDelta };
  }, [payload]);

  const restoreInitialValues = async () => {
    if (!payload || mathBusy || !initialValuesRef.current) return;
    if (activeVersionId === 'ori') {
      alert('Версия ORI защищена от записи! Переключитесь на Stage 1 в верхней панели.');
      return;
    }
    const initMat = initialValuesRef.current.matrix;
    if (initMat.length !== payload.phys_matrix.length || (initMat[0]?.length ?? 0) !== (payload.phys_matrix[0]?.length ?? 0)) {
      return;
    }
    const selChangedSinceOpen = selBounds.cells.some(
      ([r, c]) => Math.abs((payload.phys_matrix[r]?.[c] ?? 0) - (initMat[r]?.[c] ?? 0)) > 1e-6
    );
    const nextMat = payload.phys_matrix.map((row) => [...row]);
    if (selChangedSinceOpen) {
      for (const [r, c] of selBounds.cells) {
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
      const updated = await api.updateMapData(projectId, mapDef.id, nextMat, syncDuplicates);
      setPayload(updated);
      onMutated();
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setMathBusy(false);
    }
  };

  const runMath = async (op: MathOpType, overrideVal?: number) => {
    if (!payload || mathBusy) return;
    if (activeVersionId === 'ori') {
      alert('Версия ORI защищена от записи! Переключитесь на Stage 1 в верхней панели.');
      return;
    }
    const v = overrideVal !== undefined ? overrideVal : parseFloat(mathValue.replace(',', '.')) || 0;
    let targetCells = selBounds.cells;
    if (op === 'restore_ori') {
      const selHasMods = selBounds.cells.some(
        ([r, c]) => Math.abs(payload.delta_matrix[r]?.[c] ?? 0) > 1e-6
      );
      if (!selHasMods && payload.modified_cells > 0) {
        targetCells = [];
      }
    }
    setMathBusy(true);
    try {
      const updated = await api.applyMapMath(
        projectId,
        mapDef.id,
        op,
        v,
        targetCells,
        syncDuplicates
      );
      setPayload(updated);
      onMutated();
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setMathBusy(false);
    }
  };

  const commitInlineCell = async () => {
    if (!payload || !editingCell) return;
    if (activeVersionId === 'ori') {
      alert('Версия ORI защищена от записи!');
      setEditingCell(null);
      return;
    }
    const [er, ec] = editingCell;
    const parsed = parseFloat(editVal.replace(',', '.'));
    if (!Number.isNaN(parsed)) {
      const clone = payload.phys_matrix.map((row) => [...row]);
      clone[er][ec] = parsed;
      try {
        const updated = await api.updateMapData(projectId, mapDef.id, clone, syncDuplicates);
        setPayload(updated);
        onMutated();
      } catch (err) {
        alert((err as Error).message);
      }
    }
    setEditingCell(null);
  };

  const engineeringHint = useMemo(() => {
    if (!payload) return '';
    const title = mapDef.name.toLowerCase();
    if (title.includes('torque')) {
      return `Макс. подача: ${stats.max.toFixed(1)} ${mapDef.unit} (~${Math.round(stats.max * 5)} Н·м ориентировочно из расчёта ~10 мг на 50 Н·м). Не поднимайте момент ниже 1500 RPM для защиты маховика и сцепления.`;
    }
    if (title.includes('smoke')) {
      return 'Карта дымности ограничивает топливо по реальному расходу воздуха (AFR). Допустим подъём на +12..18% в зоне раскрутки турбины для устранения турбоямы.';
    }
    if (title.includes('soi') || title.includes('угол')) {
      const warn = stats.max > 36 ? ' ⚠ ВНИМАНИЕ: УОНВ превышает 36° до ВМТ — опасно для КШМ!' : '';
      return `Макс. УОНВ: ${stats.max.toFixed(1)}° BTDC (безопасный диапазон на пике мощности для CR дизеля обычно до 30–36° BTDC).${warn}`;
    }
    if (title.includes('duration') || title.includes('время')) {
      return 'Калибровка длительности импульса форсунок: на штатных распылителях рекомендуется не искажать физическую модель (декалибровку), а настраивать запрос момента и лимитеры.';
    }
    if (title.includes('boost') && !title.includes('svbl')) {
      return `Пик целевого наддува: ${stats.max.toFixed(0)} мбар. Не забудьте проверить одиночный лимитер SVBL и предел штатного датчика MAP (53324)!`;
    }
    if (title.includes('53324') || title.includes('linearization')) {
      return 'Линеаризация датчика давления MAP (ось Bosch 53324: мВ -> мбар). Меняется только при установке нестандартного 3-барного или 4-барного датчика.';
    }
    return mapDef.description || 'Выделите ячейки мышью и используйте панель групповых операций (+, %, интерполяция, сглаживание).';
  }, [payload, mapDef, stats]);

  if (!payload) {
    return <div className="loading-pane">Загрузка матрицы калибровок...</div>;
  }

  const prec = mapDef.formula.precision;
  const activeSliceRow = selFocus[0];

  return (
    <div className="map-editor-root" onMouseUp={() => setDragging(false)}>
      <div className="map-header-bar">
        <div>
          <div className="map-title-row">
            <h2>{mapDef.name}</h2>
            <span className="map-badge">{mapDef.category}</span>
            <span className="map-badge mono">
              0x{mapDef.address.toString(16).toUpperCase().padStart(5, '0')} ({mapDef.cols}×{mapDef.rows})
            </span>
            {payload.modified_cells > 0 && (
              <span className="map-badge mod-alert">Изменено ячеек: {payload.modified_cells}</span>
            )}
          </div>
          <div className="engineering-hint">{engineeringHint}</div>
        </div>

        <div className="map-header-actions">
          {mapDef.duplicate_addresses.length > 0 && (
            <label className="sync-checkbox" title="Автоматически записывать изменения во все кодовые банки (МКПП/АКПП)">
              <input
                type="checkbox"
                checked={syncDuplicates}
                onChange={(e) => setSyncDuplicates(e.target.checked)}
              />
              <span>
                Синхр. дубликаты Codeblock ({mapDef.duplicate_addresses.length}:{' '}
                {mapDef.duplicate_addresses.map((a) => `0x${a.toString(16).toUpperCase()}`).join(', ')})
              </span>
            </label>
          )}
          <button
            className="btn-secondary"
            onClick={() => onEditProperties(mapDef)}
            title="Настроить адрес, размерность, формулу пересчёта и оси карты"
          >
            ⚙ Свойства
          </button>
          <button
            className="btn-secondary"
            onClick={() => onJumpToHexAddress(mapDef.address)}
            title="Показать эту карту в Hex и 2D осциллограмме"
          >
            Показать в Hex / 2D
          </button>
        </div>
      </div>

      <div className="map-math-toolbar">
        <div className="math-group">
          <span className="tool-lbl">Вид:</span>
          {(
            [
              ['phys', `Физ. (${mapDef.unit || 'val'})`],
              ['raw', 'Raw (HEX/DEC)'],
              ['delta', 'Разница (Δ)'],
              ['percent', 'Изменение (%)'],
            ] as [CellViewMode, string][]
          ).map(([m, label]) => (
            <button
              key={m}
              className={`btn-mini ${viewMode === m ? 'active' : ''}`}
              onClick={() => setViewMode(m)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="math-group">
          <button
            className="btn-mini"
            onClick={() => {
              setSelAnchor([0, 0]);
              setSelFocus([mapDef.rows - 1, mapDef.cols - 1]);
            }}
            title={`Выделить все ячейки (сейчас выделено: ${selBounds.cells.length})`}
          >
            Всё ({mapDef.cols}×{mapDef.rows}) [{selBounds.cells.length}]
          </button>
          <input
            type="number"
            step="any"
            value={mathValue}
            onChange={(e) => setMathValue(e.target.value)}
            className="math-input"
            title="Аргумент математической операции"
          />
          <button className="btn-math" disabled={mathBusy} onClick={() => void runMath('add')}>
            +Прибавить
          </button>
          <button
            className="btn-math"
            disabled={mathBusy}
            onClick={() => void runMath('add', -(parseFloat(mathValue) || 0))}
          >
            −Вычесть
          </button>
          <button className="btn-math accent" disabled={mathBusy} onClick={() => void runMath('percent')}>
            +% Процент
          </button>
          <button className="btn-math" disabled={mathBusy} onClick={() => void runMath('set')}>
            = Задать
          </button>
          <button
            className="btn-math"
            disabled={mathBusy}
            onClick={() => void runMath('interpolate_row')}
            title="Линейная интерполяция по оси X внутри выделенных строк"
          >
            Интерп. X
          </button>
          <button
            className="btn-math"
            disabled={mathBusy}
            onClick={() => void runMath('interpolate_2d')}
            title="Билинейная 2D-интерполяция по 4 угловым ячейкам выделения"
          >
            Интерп. 2D
          </button>
          <button
            className="btn-math"
            disabled={mathBusy}
            onClick={() => void runMath('smooth', 0.65)}
            title="Сглаживание пиков 3x3 для выделенных ячеек"
          >
            Сгладить
          </button>
          <button
            className="btn-math"
            disabled={mathBusy}
            onClick={() => void restoreInitialValues()}
            title="Вернуть изначальные значения карты до ваших правок (не сбрасывая Stage 1 в заводской ORI)"
          >
            ↶ До правок
          </button>
          <button
            className="btn-math danger"
            disabled={mathBusy}
            onClick={() => void runMath('restore_ori')}
            title="Вернуть сток ORI для выделенных ячеек"
          >
            ↺ Сток ORI
          </button>
        </div>
      </div>

      <div className="map-split-grid">
        <div className="map-table-pane">
          <div className="axis-caption-top" style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
            <span>
              Ось X: <strong>{mapDef.x_axis.name}</strong> ({mapDef.x_axis.unit || 'idx'})
              {mapDef.x_axis.address !== null && (
                <span className="axis-addr-tag">
                  @ 0x{mapDef.x_axis.address.toString(16).toUpperCase()}
                </span>
              )}
            </span>
            {selStats && (
              <span className="mono" style={{ fontSize: 11, color: '#94a3b8' }}>
                Выбор: {selStats.cols}×{selStats.rows} (={selStats.count}) • [{selStats.min.toFixed(prec)}..
                {selStats.max.toFixed(prec)}] • Ø {selStats.avg.toFixed(prec)} • Σ {selStats.sum.toFixed(prec)}
              </span>
            )}
          </div>
          <div
            ref={matrixScrollRef}
            tabIndex={0}
            className="matrix-scroll-wrap"
            style={{ outline: 'none' }}
            onKeyDown={handleMatrixKeyDown}
          >
            <table className="calib-matrix-table">
              <thead>
                <tr>
                  <th
                    className="corner-th"
                    style={{ cursor: 'pointer' }}
                    title="Клик — выделить всю карту (Ctrl+A)"
                    onClick={() => {
                      matrixScrollRef.current?.focus();
                      setSelAnchor([0, 0]);
                      setSelFocus([
                        Math.max(0, payload.phys_matrix.length - 1),
                        Math.max(0, (payload.phys_matrix[0]?.length ?? 1) - 1),
                      ]);
                    }}
                  >
                    {mapDef.dimensions === 3 ? `${mapDef.y_axis.unit || 'Y'} \\ ${mapDef.x_axis.unit || 'X'}` : 'Кривая'}
                  </th>
                  {payload.x_values.map((xv, ci) => (
                    <th
                      key={ci}
                      onClick={(ev) => {
                        matrixScrollRef.current?.focus();
                        const maxR = Math.max(0, payload.phys_matrix.length - 1);
                        if (ev.shiftKey) {
                          setSelFocus([maxR, ci]);
                        } else {
                          setSelAnchor([0, ci]);
                          setSelFocus([maxR, ci]);
                        }
                      }}
                      title="Клик — выделить весь столбец (Shift+Клик — расширить)"
                    >
                      {xv.toFixed(mapDef.x_axis.formula.precision)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {payload.phys_matrix.map((row, ri) => (
                  <tr key={ri}>
                    <th
                      className="row-axis-th"
                      onClick={(ev) => {
                        matrixScrollRef.current?.focus();
                        const maxC = Math.max(0, (payload.phys_matrix[0]?.length ?? 1) - 1);
                        if (ev.shiftKey) {
                          setSelFocus([ri, maxC]);
                        } else {
                          setSelAnchor([ri, 0]);
                          setSelFocus([ri, maxC]);
                        }
                      }}
                      title="Клик — выделить всю строку (Shift+Клик — расширить)"
                    >
                      {mapDef.dimensions === 3
                        ? (payload.y_values[ri] ?? ri).toFixed(mapDef.y_axis.formula.precision)
                        : mapDef.unit || 'Z'}
                    </th>
                    {row.map((physVal, ci) => {
                      const rawVal = payload.raw_matrix[ri][ci];
                      const deltaVal = payload.delta_matrix[ri][ci];
                      const pctVal = payload.percent_matrix[ri][ci];
                      const isMod = Math.abs(deltaVal) > 1e-5;
                      const inSel =
                        ri >= selBounds.rMin &&
                        ri <= selBounds.rMax &&
                        ci >= selBounds.cMin &&
                        ci <= selBounds.cMax;

                      let text = physVal.toFixed(prec);
                      if (viewMode === 'raw') text = Math.round(rawVal).toString();
                      else if (viewMode === 'delta')
                        text = (deltaVal > 0 ? '+' : '') + deltaVal.toFixed(prec);
                      else if (viewMode === 'percent')
                        text = (pctVal > 0 ? '+' : '') + pctVal.toFixed(1) + '%';

                      const norm = (physVal - stats.min) / (stats.max - stats.min);

                      const bgColor = cellHeatBg(norm, isMod);
                      const modOverlay = isMod ? `linear-gradient(135deg, rgba(251, 191, 36, 0.35) 0%, rgba(245, 158, 11, 0.15) 100%)` : 'none';

                      return (
                        <td
                          key={ci}
                          data-rc={`${ri},${ci}`}
                          className={`calib-cell ${inSel ? 'sel' : ''} ${isMod ? 'modified' : ''}`}
                          style={{ backgroundColor: bgColor, backgroundImage: modOverlay }}
                          title={`ORI: ${payload.ori_phys_matrix[ri][ci].toFixed(prec)} | MOD: ${physVal.toFixed(prec)} | Δ: ${deltaVal.toFixed(prec)} (${pctVal.toFixed(1)}%)`}
                          onMouseDown={(ev) => {
                            matrixScrollRef.current?.focus();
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
                            setEditVal(physVal.toFixed(prec));
                          }}
                        >
                          {editingCell && editingCell[0] === ri && editingCell[1] === ci ? (
                            <input
                              autoFocus
                              className="cell-inline-input"
                              value={editVal}
                              onChange={(e) => setEditVal(e.target.value)}
                              onBlur={commitInlineCell}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') commitInlineCell();
                                if (e.key === 'Escape') setEditingCell(null);
                              }}
                            />
                          ) : (
                            text
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="color-scale-legend">
              <div className="color-scale-bar"></div>
              <div className="color-scale-labels">
                <span className="color-scale-label">{stats.min.toFixed(prec)}</span>
                <span className="color-scale-label">{(stats.min + (stats.max - stats.min) / 2).toFixed(prec)}</span>
                <span className="color-scale-label">{stats.max.toFixed(prec)}</span>
              </div>
              <span className="color-scale-key">
                <span className="color-scale-dot" style={{ background: '#fbbf24' }}></span>
                изменено
              </span>
            </div>
          </div>
        </div>

        <div className="map-visual-pane">
          <div className="visual-pane-tabs">
            <button
              className={`btn-mini ${rightTab === '3d' ? 'active' : ''}`}
              onClick={() => setRightTab('3d')}
            >
              3D Поверхность (WebGL)
            </button>
            <button
              className={`btn-mini ${rightTab === '2d_slice' ? 'active' : ''}`}
              onClick={() => setRightTab('2d_slice')}
            >
              2D Срез по строке (ORI vs MOD)
            </button>
            {rightTab === '3d' && (
              <label className="wire-toggle">
                <input
                  type="checkbox"
                  checked={showOriWireframe}
                  onChange={(e) => setShowOriWireframe(e.target.checked)}
                />
                <span>Каркас ORI (Сток)</span>
              </label>
            )}
          </div>

          {rightTab === '3d' ? (
            <Surface3D
              physMatrix={payload.phys_matrix}
              oriMatrix={payload.ori_phys_matrix}
              xValues={payload.x_values}
              yValues={payload.y_values}
              xLabel={`${mapDef.x_axis.name} (${mapDef.x_axis.unit})`}
              yLabel={`${mapDef.y_axis.name} (${mapDef.y_axis.unit})`}
              zLabel={`${mapDef.name} (${mapDef.unit})`}
              showOriWireframe={showOriWireframe}
            />
          ) : (
            <div className="slice2d-box">
              <div className="slice2d-caption">
                Срез строки #{activeSliceRow + 1} (
                {mapDef.dimensions === 3
                  ? `${mapDef.y_axis.name}: ${(payload.y_values[activeSliceRow] ?? 0).toFixed(0)} ${mapDef.y_axis.unit}`
                  : mapDef.name}
                )
              </div>
              <svg viewBox="0 0 560 280" className="slice2d-svg">
                <rect x="0" y="0" width="560" height="280" fill="#090d14" />
                {[0.2, 0.4, 0.6, 0.8].map((gy, i) => (
                  <line
                    key={i}
                    x1="40"
                    y1={20 + gy * 220}
                    x2="540"
                    y2={20 + gy * 220}
                    stroke="#1b263b"
                    strokeDasharray="3 3"
                  />
                ))}
                <polyline
                  fill="none"
                  stroke="#10b981"
                  strokeWidth="2.2"
                  strokeDasharray="5 4"
                  points={payload.ori_phys_matrix[activeSliceRow]
                    .map((v, idx, arr) => {
                      const x = 40 + (idx / Math.max(1, arr.length - 1)) * 500;
                      const y = 240 - ((v - stats.min) / (stats.max - stats.min)) * 210;
                      return `${x},${y}`;
                    })
                    .join(' ')}
                />
                <polyline
                  fill="none"
                  stroke="#f59e0b"
                  strokeWidth="2.6"
                  points={payload.phys_matrix[activeSliceRow]
                    .map((v, idx, arr) => {
                      const x = 40 + (idx / Math.max(1, arr.length - 1)) * 500;
                      const y = 240 - ((v - stats.min) / (stats.max - stats.min)) * 210;
                      return `${x},${y}`;
                    })
                    .join(' ')}
                />
                {payload.phys_matrix[activeSliceRow].map((v, idx, arr) => {
                  const x = 40 + (idx / Math.max(1, arr.length - 1)) * 500;
                  const y = 240 - ((v - stats.min) / (stats.max - stats.min)) * 210;
                  return <circle key={idx} cx={x} cy={y} r={3.8} fill="#fbbf24" />;
                })}
              </svg>
              <div className="slice2d-legend">
                <span className="badge-ori">-- Зелёный пунктир: ORI (Сток)</span>
                <span className="badge-mod">― Оранжевый: MOD (Тюн)</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
