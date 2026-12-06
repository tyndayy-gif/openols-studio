import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, dataTypeByteSize, readValueAt } from '../api';
import type { ByteOrder, DataType, DiffRange, MapDefinition } from '../types';

interface HexViewerProps {
  projectId: string;
  activeVersionId: string;
  totalSize: number;
  currentOffset: number;
  onChangeOffset: (offset: number) => void;
  dataType: DataType;
  byteOrder: ByteOrder;
  maps: MapDefinition[];
  diffs: DiffRange[];
  onSelectMap: (map: MapDefinition) => void;
  onCreatedMap: (map: MapDefinition) => void;
  onBinaryMutated: () => void;
  refreshTrigger: number;
}

const VISIBLE_ROWS = 28;

export const HexViewer: React.FC<HexViewerProps> = ({
  projectId,
  activeVersionId,
  totalSize,
  currentOffset,
  onChangeOffset,
  dataType,
  byteOrder,
  maps,
  diffs,
  onSelectMap,
  onCreatedMap,
  onBinaryMutated,
  refreshTrigger,
}) => {
  const [colsCount, setColsCount] = useState<number>(16);
  const [byteAlignShift, setByteAlignShift] = useState<number>(0);
  const [displayHex, setDisplayHex] = useState<boolean>(false);
  const [jumpInput, setJumpInput] = useState<string>('');
  const [slice, setSlice] = useState<{
    offset: number;
    active: Uint8Array;
    compare: Uint8Array;
  } | null>(null);

  const [selStartAddr, setSelStartAddr] = useState<number | null>(null);
  const [selEndAddr, setSelEndAddr] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const gridBodyRef = useRef<HTMLDivElement | null>(null);
  const lastMouseYRef = useRef<number>(0);

  const [editingAddr, setEditingAddr] = useState<number | null>(null);
  const [editText, setEditText] = useState<string>('');

  const [showCreateModal, setShowCreateModal] = useState<boolean>(false);
  const [newMapName, setNewMapName] = useState<string>('Custom Map');
  const [newMapCategory, setNewMapCategory] = useState<string>('User Maps');
  const [newMapUnit, setNewMapUnit] = useState<string>('mg/str');
  const [newMapFactor, setNewMapFactor] = useState<string>('0.01');
  const [newMapOffset, setNewMapOffset] = useState<string>('0');

  const elemSize = dataTypeByteSize(dataType);
  const rowByteStride = colsCount * elemSize;
  const pageBytes = VISIBLE_ROWS * rowByteStride;

  const effectiveBaseOffset = Math.max(
    0,
    Math.min(Math.max(0, totalSize - elemSize), currentOffset + byteAlignShift)
  );

  useEffect(() => {
    let cancelled = false;
    api
      .getBinarySlice(projectId, effectiveBaseOffset, pageBytes + 64, 'ori')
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
  }, [projectId, effectiveBaseOffset, pageBytes, refreshTrigger]);

  const visibleMaps = useMemo(() => {
    const end = effectiveBaseOffset + pageBytes;
    return maps.filter((m) => {
      const mEnd = m.address + m.rows * m.cols * dataTypeByteSize(m.data_type);
      return mEnd > effectiveBaseOffset && m.address < end;
    });
  }, [maps, effectiveBaseOffset, pageBytes]);

  const findMapAtAddr = (addr: number): MapDefinition | undefined =>
    visibleMaps.find((m) => {
      const mEnd = m.address + m.rows * m.cols * dataTypeByteSize(m.data_type);
      return addr >= m.address && addr < mEnd;
    });

  const formatCell = (val: number): string => {
    if (dataType === 'f32') {
      return Number.isFinite(val) ? val.toFixed(2) : 'NaN';
    }
    if (displayHex) {
      const unsigned = val < 0 ? (val >>> 0) & ((1 << (elemSize * 8)) - 1) : val;
      return unsigned.toString(16).toUpperCase().padStart(elemSize * 2, '0');
    }
    return Math.round(val).toString().padStart(elemSize === 1 ? 3 : 5, ' ');
  };

  const handleJump = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = jumpInput.trim().replace(/^0x/i, '');
    const parsed = parseInt(cleaned, 16);
    if (!Number.isNaN(parsed)) {
      onChangeOffset(Math.max(0, Math.min(totalSize - elemSize, parsed)));
    }
  };

  const submitCellEdit = async () => {
    if (editingAddr === null) return;
    if (activeVersionId === 'ori') {
      alert('Эталонная версия ORI защищена от изменений. Переключитесь на рабочую версию Stage 1.');
      setEditingAddr(null);
      return;
    }
    const num = displayHex && dataType !== 'f32' ? parseInt(editText, 16) : parseFloat(editText);
    if (!Number.isNaN(num)) {
      try {
        await api.writeDirectValues(projectId, editingAddr, dataType, byteOrder, [num]);
        onBinaryMutated();
      } catch (err) {
        alert((err as Error).message);
      }
    }
    setEditingAddr(null);
  };

  const selectionSummary = useMemo(() => {
    if (selStartAddr === null || selEndAddr === null) return null;
    const lo = Math.min(selStartAddr, selEndAddr);
    const hi = Math.max(selStartAddr, selEndAddr);
    const count = Math.max(1, Math.floor((hi - lo) / elemSize) + 1);
    const estRows = Math.max(1, Math.floor(count / colsCount));
    const estCols = count < colsCount ? count : colsCount;
    return { start: lo, end: hi, count, rows: estRows, cols: estCols };
  }, [selStartAddr, selEndAddr, elemSize, colsCount]);

  // Global mouseup + drag-to-edge auto-scroll while selecting with mouse
  useEffect(() => {
    if (!isDragging) return;
    const onWinUp = () => setIsDragging(false);
    const onWinMove = (ev: MouseEvent) => {
      lastMouseYRef.current = ev.clientY;
    };
    window.addEventListener('mouseup', onWinUp);
    window.addEventListener('mousemove', onWinMove);

    const timer = window.setInterval(() => {
      const box = gridBodyRef.current?.getBoundingClientRect();
      if (!box) return;
      const y = lastMouseYRef.current;
      let deltaRows = 0;
      if (y > box.bottom - 22) {
        deltaRows = y > box.bottom + 24 ? 3 : 1;
      } else if (y < box.top + 22) {
        deltaRows = y < box.top - 24 ? -3 : -1;
      }
      if (deltaRows !== 0) {
        const maxOff = Math.max(0, totalSize - rowByteStride);
        const nextOff = Math.max(0, Math.min(maxOff, currentOffset + deltaRows * rowByteStride));
        if (nextOff !== currentOffset) {
          onChangeOffset(nextOff);
          setSelEndAddr((prev) => {
            const base = prev ?? effectiveBaseOffset;
            return Math.max(0, Math.min(Math.max(0, totalSize - elemSize), base + deltaRows * rowByteStride));
          });
        }
      }
    }, 60);

    return () => {
      window.removeEventListener('mouseup', onWinUp);
      window.removeEventListener('mousemove', onWinMove);
      window.clearInterval(timer);
    };
  }, [isDragging, currentOffset, effectiveBaseOffset, rowByteStride, totalSize, elemSize, onChangeOffset]);

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      const tag = (ev.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (editingAddr !== null) return;

      const code = ev.code;
      const key = ev.key;
      const maxAddr = Math.max(0, totalSize - elemSize);
      const cur = selEndAddr ?? selStartAddr ?? effectiveBaseOffset;
      let nextAddr: number | null = null;

      if (key === 'ArrowRight' || code === 'Numpad6') {
        nextAddr = Math.min(maxAddr, cur + elemSize);
      } else if (key === 'ArrowLeft' || code === 'Numpad4') {
        nextAddr = Math.max(0, cur - elemSize);
      } else if (key === 'ArrowDown' || code === 'Numpad2') {
        nextAddr = Math.min(maxAddr, cur + rowByteStride);
      } else if (key === 'ArrowUp' || code === 'Numpad8') {
        nextAddr = Math.max(0, cur - rowByteStride);
      } else if (key === 'PageDown' || code === 'Numpad3') {
        nextAddr = Math.min(maxAddr, cur + (VISIBLE_ROWS - 1) * rowByteStride);
      } else if (key === 'PageUp' || code === 'Numpad9') {
        nextAddr = Math.max(0, cur - (VISIBLE_ROWS - 1) * rowByteStride);
      } else if (key === 'Home' || code === 'Numpad7') {
        nextAddr = ev.ctrlKey ? 0 : Math.floor(cur / rowByteStride) * rowByteStride;
      } else if (key === 'End' || code === 'Numpad1') {
        nextAddr = ev.ctrlKey
          ? maxAddr
          : Math.min(maxAddr, Math.floor(cur / rowByteStride) * rowByteStride + (colsCount - 1) * elemSize);
      }

      if (nextAddr !== null) {
        ev.preventDefault();
        if (ev.shiftKey) {
          if (selStartAddr === null) setSelStartAddr(cur);
          setSelEndAddr(nextAddr);
        } else {
          setSelStartAddr(nextAddr);
          setSelEndAddr(nextAddr);
        }
        const viewEnd = effectiveBaseOffset + VISIBLE_ROWS * rowByteStride;
        if (nextAddr < effectiveBaseOffset) {
          onChangeOffset(Math.max(0, Math.floor(nextAddr / rowByteStride) * rowByteStride));
        } else if (nextAddr >= viewEnd) {
          const targetRow = Math.floor(nextAddr / rowByteStride) - VISIBLE_ROWS + 1;
          onChangeOffset(
            Math.max(0, Math.min(Math.max(0, totalSize - rowByteStride), targetRow * rowByteStride))
          );
        }
        return;
      }

      if (ev.key === 'w' || ev.key === 'W' || ev.key === 'ц' || ev.key === 'Ц') {
        setColsCount((c) => Math.max(4, c - 1));
      } else if (ev.key === 'm' || ev.key === 'M' || ev.key === 'ь' || ev.key === 'Ь') {
        setColsCount((c) => Math.min(32, c + 1));
      } else if ((ev.key === 'k' || ev.key === 'K' || ev.key === 'л' || ev.key === 'Л') && selectionSummary) {
        ev.preventDefault();
        setShowCreateModal(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    selectionSummary,
    editingAddr,
    totalSize,
    elemSize,
    selStartAddr,
    selEndAddr,
    effectiveBaseOffset,
    rowByteStride,
    colsCount,
    onChangeOffset,
  ]);

  const sortedMaps = useMemo(
    () => [...maps].sort((a, b) => a.address - b.address),
    [maps]
  );
  const [mapCursorIdx, setMapCursorIdx] = useState<number>(-1);

  const jumpMap = (dir: -1 | 1) => {
    if (sortedMaps.length === 0) return;
    let nextIdx: number;
    if (mapCursorIdx >= 0 && mapCursorIdx < sortedMaps.length) {
      nextIdx = (mapCursorIdx + dir + sortedMaps.length) % sortedMaps.length;
    } else if (dir === 1) {
      const found = sortedMaps.findIndex((m) => m.address > currentOffset + elemSize);
      nextIdx = found >= 0 ? found : 0;
    } else {
      let found = -1;
      for (let i = sortedMaps.length - 1; i >= 0; i--) {
        if (sortedMaps[i].address < currentOffset) {
          found = i;
          break;
        }
      }
      nextIdx = found >= 0 ? found : sortedMaps.length - 1;
    }
    const target = sortedMaps[nextIdx];
    setMapCursorIdx(nextIdx);
    onChangeOffset(Math.max(0, target.address));
    setSelStartAddr(target.address);
    const mapBytes = Math.max(elemSize, target.rows * target.cols * dataTypeByteSize(target.data_type));
    setSelEndAddr(target.address + mapBytes - elemSize);
  };

  const jumpDiff = (dir: -1 | 1) => {
    if (diffs.length === 0) return;
    if (dir === 1) {
      const next = diffs.find((d) => d.start > currentOffset + rowByteStride) ?? diffs[0];
      onChangeOffset(Math.max(0, next.start));
      setSelStartAddr(next.start);
      setSelEndAddr(Math.max(next.start, next.end - elemSize));
    } else {
      const prev =
        [...diffs].reverse().find((d) => d.start < currentOffset) ?? diffs[diffs.length - 1];
      onChangeOffset(Math.max(0, prev.start));
      setSelStartAddr(prev.start);
      setSelEndAddr(Math.max(prev.start, prev.end - elemSize));
    }
  };

  const handleCreateMap = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectionSummary) return;
    try {
      const created = await api.createMapFromSelection(projectId, {
        name: newMapName,
        category: newMapCategory,
        unit: newMapUnit,
        address: selectionSummary.start,
        rows: selectionSummary.rows,
        cols: selectionSummary.cols,
        data_type: dataType,
        byte_order: byteOrder,
        factor: parseFloat(newMapFactor) || 1.0,
        offset: parseFloat(newMapOffset) || 0.0,
        precision: 2,
      });
      setShowCreateModal(false);
      onCreatedMap(created);
    } catch (err) {
      alert((err as Error).message);
    }
  };

  return (
    <div className="hex-viewer-container" onMouseUp={() => setIsDragging(false)}>
      <div className="hex-toolbar">
        <div className="hex-tool-group">
          <button
            className={`btn-mini ${!displayHex ? 'active' : ''}`}
            onClick={() => setDisplayHex(false)}
          >
            DEC (10)
          </button>
          <button
            className={`btn-mini ${displayHex ? 'active' : ''}`}
            onClick={() => setDisplayHex(true)}
          >
            HEX (16)
          </button>
        </div>

        <div className="hex-tool-group">
          <span className="tool-lbl">Колонок (W/M):</span>
          <button className="btn-mini" onClick={() => setColsCount((c) => Math.max(4, c - 1))}>
            −
          </button>
          <span className="mono-badge">{colsCount}</span>
          <button className="btn-mini" onClick={() => setColsCount((c) => Math.min(32, c + 1))}>
            +
          </button>
          {[8, 13, 16, 19, 20].map((preset) => (
            <button
              key={preset}
              className={`btn-mini ${colsCount === preset ? 'active' : ''}`}
              onClick={() => setColsCount(preset)}
            >
              {preset}
            </button>
          ))}
        </div>

        <div className="hex-tool-group">
          <span className="tool-lbl">Сдвиг байт:</span>
          {[0, 1, 2, 3].map((sh) => (
            <button
              key={sh}
              className={`btn-mini ${byteAlignShift === sh ? 'active' : ''}`}
              onClick={() => setByteAlignShift(sh)}
            >
              +{sh}
            </button>
          ))}
        </div>

        <form className="hex-jump-form" onSubmit={handleJump}>
          <input
            type="text"
            placeholder="Адрес (напр. 60100)"
            value={jumpInput}
            onChange={(e) => setJumpInput(e.target.value)}
            className="input-compact"
          />
          <button type="submit" className="btn-mini">
            Перейти
          </button>
        </form>

        <div className="hex-tool-group">
          <button
            className="btn-mini active"
            disabled={sortedMaps.length === 0}
            onClick={() => jumpMap(-1)}
            title="Перейти к предыдущей карте по порядку"
          >
            ◀ Пред. карта
          </button>
          <button
            className="btn-mini active"
            disabled={sortedMaps.length === 0}
            onClick={() => jumpMap(1)}
            title="Перейти к следующей карте по порядку"
          >
            След. карта ▶ ({mapCursorIdx >= 0 ? `${mapCursorIdx + 1}/` : ''}
            {sortedMaps.length})
          </button>
          <button
            className="btn-mini"
            disabled={diffs.length === 0}
            onClick={() => jumpDiff(-1)}
            title="Предыдущее отличие ORI vs MOD"
          >
            ◀ Пред. Δ
          </button>
          <button
            className="btn-mini"
            disabled={diffs.length === 0}
            onClick={() => jumpDiff(1)}
            title="Следующее отличие ORI vs MOD"
          >
            След. Δ ▶ ({diffs.length})
          </button>
        </div>

        {selectionSummary && (
          <button
            className="btn-accent-mini"
            onClick={() => setShowCreateModal(true)}
            title="Создать калибровочную карту из выделенной области (клавиша K в WinOLS)"
          >
            + Создать карту [K] ({selectionSummary.cols}×{selectionSummary.rows} @ 0x
            {selectionSummary.start.toString(16).toUpperCase()})
          </button>
        )}
      </div>

      <div
        ref={gridBodyRef}
        tabIndex={0}
        className="hex-grid-body"
        style={{ outline: 'none' }}
        onWheel={(e) => {
          const deltaRows = e.deltaY > 0 ? 4 : -4;
          const step = deltaRows * rowByteStride;
          const next = Math.max(
            0,
            Math.min(Math.max(0, totalSize - rowByteStride), currentOffset + step)
          );
          onChangeOffset(next);
          if (isDragging) {
            setSelEndAddr((prev) => {
              const base = prev ?? effectiveBaseOffset;
              return Math.max(0, Math.min(Math.max(0, totalSize - elemSize), base + step));
            });
          }
        }}
      >
        <div className="hex-table-wrap">
          <table className="hex-table">
            <thead>
              <tr>
                <th className="addr-col">Адрес</th>
                {Array.from({ length: colsCount }).map((_, ci) => (
                  <th key={ci}>+{(ci * elemSize).toString(16).toUpperCase().padStart(2, '0')}</th>
                ))}
                <th className="ascii-col">ASCII / Карта</th>
              </tr>
            </thead>
            <tbody>
              {slice &&
                Array.from({ length: VISIBLE_ROWS }).map((_, ri) => {
                  const rowRelByte = ri * rowByteStride;
                  const rowAbsAddr = slice.offset + rowRelByte;
                  if (rowAbsAddr >= totalSize) return null;

                  let asciiStr = '';
                  const maxAscii = Math.min(slice.active.length, rowRelByte + rowByteStride);
                  for (let b = rowRelByte; b < maxAscii; b++) {
                    const ch = slice.active[b];
                    asciiStr += ch >= 32 && ch <= 126 ? String.fromCharCode(ch) : '·';
                  }
                  const rowMap = findMapAtAddr(rowAbsAddr);

                  return (
                    <tr key={rowAbsAddr}>
                      <td className="addr-col">
                        0x{rowAbsAddr.toString(16).toUpperCase().padStart(6, '0')}
                      </td>
                      {Array.from({ length: colsCount }).map((_, ci) => {
                        const cellRel = rowRelByte + ci * elemSize;
                        const cellAddr = slice.offset + cellRel;
                        const modVal = readValueAt(slice.active, cellRel, dataType, byteOrder);
                        const oriVal = readValueAt(slice.compare, cellRel, dataType, byteOrder);

                        if (modVal === null) {
                          return <td key={ci} className="hex-cell empty" />;
                        }

                        const diff = oriVal !== null ? modVal - oriVal : 0;
                        const mapRef = findMapAtAddr(cellAddr);
                        const isSelected =
                          selectionSummary !== null &&
                          cellAddr >= selectionSummary.start &&
                          cellAddr <= selectionSummary.end;

                        let cls = 'hex-cell';
                        if (mapRef) {
                          cls += mapRef.source === 'scanner' ? ' in-map in-map-potential' : ' in-map in-map-user';
                          if (cellAddr === mapRef.address) cls += ' in-map-start';
                        }
                        if (Math.abs(diff) > 1e-6) cls += diff > 0 ? ' diff-inc' : ' diff-dec';
                        if (isSelected) cls += ' selected';

                        const barNorm =
                          dataType === 'u16'
                            ? Math.min(1, modVal / 16000)
                            : dataType === 'u8'
                            ? modVal / 255
                            : 0;

                        return (
                          <td
                            key={ci}
                            className={cls}
                            title={
                              `0x${cellAddr.toString(16).toUpperCase()}` +
                              (oriVal !== null ? ` | ORI: ${oriVal} | MOD: ${modVal}` : '') +
                              (mapRef ? ` | ${mapRef.name}` : '')
                            }
                            onMouseDown={(ev) => {
                              gridBodyRef.current?.focus();
                              lastMouseYRef.current = ev.clientY;
                              if (ev.shiftKey && selStartAddr !== null) {
                                setSelEndAddr(cellAddr);
                              } else {
                                setSelStartAddr(cellAddr);
                                setSelEndAddr(cellAddr);
                              }
                              setIsDragging(true);
                            }}
                            onMouseEnter={() => {
                              if (isDragging) setSelEndAddr(cellAddr);
                            }}
                            onDoubleClick={() => {
                              if (mapRef) {
                                onSelectMap(mapRef);
                              } else {
                                setEditingAddr(cellAddr);
                                setEditText(
                                  displayHex && dataType !== 'f32'
                                    ? Math.round(modVal).toString(16).toUpperCase()
                                    : String(modVal)
                                );
                              }
                            }}
                          >
                            {editingAddr === cellAddr ? (
                              <input
                                autoFocus
                                className="cell-inline-input"
                                value={editText}
                                onChange={(e) => setEditText(e.target.value)}
                                onBlur={submitCellEdit}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') submitCellEdit();
                                  if (e.key === 'Escape') setEditingAddr(null);
                                }}
                              />
                            ) : (
                              <>
                                <span>{formatCell(modVal)}</span>
                                {barNorm > 0.05 && (
                                  <div
                                    className="cell-mini-bar"
                                    style={{ width: `${Math.round(barNorm * 100)}%` }}
                                  />
                                )}
                              </>
                            )}
                          </td>
                        );
                      })}
                      <td className="ascii-col">
                        {rowMap ? (
                          <button
                            className="row-map-chip"
                            onClick={() => onSelectMap(rowMap)}
                            title={`Открыть карту ${rowMap.name}`}
                          >
                            {rowMap.name}
                          </button>
                        ) : (
                          <span className="ascii-mono">{asciiStr.slice(0, 24)}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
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

      {showCreateModal && selectionSummary && (
        <div className="modal-backdrop" onClick={() => setShowCreateModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h3>Создание пользовательской карты из выделения</h3>
            <p className="muted-note">
              Начало: <code>0x{selectionSummary.start.toString(16).toUpperCase()}</code> • Размер:{' '}
              <strong>
                {selectionSummary.cols} × {selectionSummary.rows}
              </strong>{' '}
              ({dataType.toUpperCase()} {byteOrder.toUpperCase()})
            </p>
            <form onSubmit={handleCreateMap} className="form-grid">
              <label>
                Название карты:
                <input
                  value={newMapName}
                  onChange={(e) => setNewMapName(e.target.value)}
                  required
                />
              </label>
              <label>
                Категория:
                <input
                  value={newMapCategory}
                  onChange={(e) => setNewMapCategory(e.target.value)}
                />
              </label>
              <label>
                Единица измерения (Z):
                <input value={newMapUnit} onChange={(e) => setNewMapUnit(e.target.value)} />
              </label>
              <label>
                Множитель (Factor):
                <input value={newMapFactor} onChange={(e) => setNewMapFactor(e.target.value)} />
              </label>
              <label>
                Смещение (Offset):
                <input value={newMapOffset} onChange={(e) => setNewMapOffset(e.target.value)} />
              </label>
              <div className="modal-actions">
                <button type="button" className="btn-secondary" onClick={() => setShowCreateModal(false)}>
                  Отмена
                </button>
                <button type="submit" className="btn-primary">
                  Добавить в дерево карт
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

