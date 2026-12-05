import React, { useEffect, useMemo, useState } from 'react';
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

  useEffect(() => {
    let cancelled = false;
    api
      .getMapData(projectId, mapDef.id)
      .then((res) => {
        if (!cancelled) {
          setPayload(res);
          setSelAnchor([0, 0]);
          setSelFocus([Math.min(res.map_def.rows - 1, 0), Math.min(res.map_def.cols - 1, 0)]);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectId, mapDef.id, activeVersionId, refreshTrigger]);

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

  const runMath = async (op: MathOpType, overrideVal?: number) => {
    if (!payload) return;
    if (activeVersionId === 'ori') {
      alert('Версия ORI защищена от записи! Переключитесь на Stage 1 в верхней панели.');
      return;
    }
    const v = overrideVal !== undefined ? overrideVal : parseFloat(mathValue) || 0;
    try {
      const updated = await api.applyMapMath(
        projectId,
        mapDef.id,
        op,
        v,
        selBounds.cells,
        syncDuplicates
      );
      setPayload(updated);
      onMutated();
    } catch (err) {
      alert((err as Error).message);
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
    const parsed = parseFloat(editVal);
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
          >
            Всё ({mapDef.cols}×{mapDef.rows})
          </button>
          <input
            type="number"
            step="any"
            value={mathValue}
            onChange={(e) => setMathValue(e.target.value)}
            className="math-input"
            title="Аргумент математической операции"
          />
          <button className="btn-math" onClick={() => runMath('add')}>
            +Прибавить
          </button>
          <button className="btn-math" onClick={() => runMath('add', -(parseFloat(mathValue) || 0))}>
            −Вычесть
          </button>
          <button className="btn-math accent" onClick={() => runMath('percent')}>
            +% Процент
          </button>
          <button className="btn-math" onClick={() => runMath('set')}>
            = Задать
          </button>
          <button
            className="btn-math"
            onClick={() => runMath('interpolate_row')}
            title="Линейная интерполяция по оси X внутри выделенных строк"
          >
            Интерп. X
          </button>
          <button
            className="btn-math"
            onClick={() => runMath('interpolate_2d')}
            title="Билинейная 2D-интерполяция по 4 угловым ячейкам выделения"
          >
            Интерп. 2D
          </button>
          <button className="btn-math" onClick={() => runMath('smooth')} title="Сглаживание пиков 3x3">
            Сгладить
          </button>
          <button className="btn-math danger" onClick={() => runMath('restore_ori')} title="Вернуть сток ORI для выделенных ячеек">
            ↺ Сток ORI
          </button>
        </div>
      </div>

      <div className="map-split-grid">
        <div className="map-table-pane">
          <div className="axis-caption-top">
            Ось X: <strong>{mapDef.x_axis.name}</strong> ({mapDef.x_axis.unit || 'idx'})
            {mapDef.x_axis.address !== null && (
              <span className="axis-addr-tag">
                @ 0x{mapDef.x_axis.address.toString(16).toUpperCase()}
              </span>
            )}
          </div>
          <div className="matrix-scroll-wrap">
            <table className="calib-matrix-table">
              <thead>
                <tr>
                  <th className="corner-th">
                    {mapDef.dimensions === 3 ? `${mapDef.y_axis.unit || 'Y'} \\ ${mapDef.x_axis.unit || 'X'}` : 'Кривая'}
                  </th>
                  {payload.x_values.map((xv, ci) => (
                    <th
                      key={ci}
                      onClick={() => {
                        setSelAnchor([0, ci]);
                        setSelFocus([mapDef.rows - 1, ci]);
                      }}
                      title="Клик — выделить весь столбец"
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
                      onClick={() => {
                        setSelAnchor([ri, 0]);
                        setSelFocus([ri, mapDef.cols - 1]);
                      }}
                      title="Клик — выделить всю строку"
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
                          className={`calib-cell ${inSel ? 'sel' : ''} ${isMod ? 'modified' : ''}`}
                          style={{ backgroundColor: bgColor, backgroundImage: modOverlay }}
                          title={`ORI: ${payload.ori_phys_matrix[ri][ci].toFixed(prec)} | MOD: ${physVal.toFixed(prec)} | Δ: ${deltaVal.toFixed(prec)} (${pctVal.toFixed(1)}%)`}
                          onMouseDown={() => {
                            setSelAnchor([ri, ci]);
                            setSelFocus([ri, ci]);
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
