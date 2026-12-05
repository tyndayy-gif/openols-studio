import React, { useEffect, useRef, useState } from 'react';
import { api, dataTypeByteSize, readValueAt } from '../api';
import type { ByteOrder, DataType, DiffRange, MapDefinition } from '../types';

interface Oscilloscope2DProps {
  projectId: string;
  activeVersionId: string;
  totalSize: number;
  currentOffset: number;
  onChangeOffset: (newOffset: number) => void;
  dataType: DataType;
  byteOrder: ByteOrder;
  maps: MapDefinition[];
  diffs: DiffRange[];
  onSelectMap: (map: MapDefinition) => void;
  refreshTrigger: number;
}

export const Oscilloscope2D: React.FC<Oscilloscope2DProps> = ({
  projectId,
  totalSize,
  currentOffset,
  onChangeOffset,
  dataType,
  byteOrder,
  maps,
  diffs,
  onSelectMap,
  refreshTrigger,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [samplesCount, setSamplesCount] = useState<number>(512);
  const [oriByteShift, setOriByteShift] = useState<number>(0);
  const [resizeTick, setResizeTick] = useState<number>(0);
  const [sliceData, setSliceData] = useState<{
    offset: number;
    active: Uint8Array;
    compare: Uint8Array;
  } | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{
    address: number;
    modVal: number;
    oriVal: number;
    mapHit: MapDefinition | null;
  } | null>(null);

  const elemSize = dataTypeByteSize(dataType);
  const byteSpan = samplesCount * elemSize;

  useEffect(() => {
    let cancelled = false;
    const alignedOffset = Math.max(0, Math.min(Math.max(0, totalSize - byteSpan), currentOffset));
    api
      .getBinarySlice(projectId, alignedOffset, Math.min(262144, Math.max(256, byteSpan)), 'ori')
      .then((res) => {
        if (!cancelled) {
          setSliceData({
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
  }, [projectId, currentOffset, byteSpan, totalSize, refreshTrigger]);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const obs = new ResizeObserver(() => setResizeTick((t) => t + 1));
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !sliceData) return;

    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    ctx.fillStyle = '#090d15';
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = '#182234';
    ctx.lineWidth = 1;
    for (let gx = 0; gx <= 10; gx++) {
      const x = (gx / 10) * w;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let gy = 0; gy <= 6; gy++) {
      const y = (gy / 6) * h;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    const nSamples = Math.floor(sliceData.active.length / elemSize);
    if (nSamples < 2) return;

    const modVals = new Float64Array(nSamples);
    const oriVals = new Float64Array(nSamples);
    let vMin = Infinity;
    let vMax = -Infinity;

    for (let i = 0; i < nSamples; i++) {
      const mv = readValueAt(sliceData.active, i * elemSize, dataType, byteOrder) ?? 0;
      const cmpOff = i * elemSize + oriByteShift;
      const ov = readValueAt(sliceData.compare, cmpOff, dataType, byteOrder) ?? mv;
      const safeM = Number.isFinite(mv) ? mv : 0;
      const safeO = Number.isFinite(ov) ? ov : 0;
      modVals[i] = safeM;
      oriVals[i] = safeO;
      if (safeM < vMin) vMin = safeM;
      if (safeO < vMin) vMin = safeO;
      if (safeM > vMax) vMax = safeM;
      if (safeO > vMax) vMax = safeO;
    }

    if (!Number.isFinite(vMin) || vMax <= vMin) {
      vMin = 0;
      vMax = dataType.includes('16') ? 65535 : 255;
    }
    const vSpan = Math.max(1, vMax - vMin);
    const padY = 24;
    const plotH = Math.max(40, h - padY * 2);

    const winStart = sliceData.offset;
    const winEnd = sliceData.offset + sliceData.active.length;

    for (const m of maps) {
      const mByteLen = m.rows * m.cols * dataTypeByteSize(m.data_type);
      const mEnd = m.address + mByteLen;
      if (mEnd > winStart && m.address < winEnd) {
        const x1 = Math.max(0, ((m.address - winStart) / (winEnd - winStart)) * w);
        const x2 = Math.min(w, ((mEnd - winStart) / (winEnd - winStart)) * w);
        ctx.fillStyle = 'rgba(59, 130, 246, 0.14)';
        ctx.fillRect(x1, 0, Math.max(3, x2 - x1), h);
        ctx.strokeStyle = 'rgba(96, 165, 250, 0.55)';
        ctx.strokeRect(x1, 1, Math.max(3, x2 - x1), h - 2);

        if (x2 - x1 > 45) {
          ctx.fillStyle = '#93c5fd';
          ctx.font = '11px Inter, Segoe UI, sans-serif';
          ctx.fillText(m.name.slice(0, 28), x1 + 5, 15);
        }
      }
    }

    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    for (let i = 0; i < nSamples; i++) {
      const x = (i / (nSamples - 1)) * w;
      const y = h - padY - ((oriVals[i] - vMin) / vSpan) * plotH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i < nSamples; i++) {
      const x = (i / (nSamples - 1)) * w;
      const y = h - padY - ((modVals[i] - vMin) / vSpan) * plotH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    ctx.fillStyle = '#ef4444';
    for (let i = 0; i < nSamples; i++) {
      if (Math.abs(modVals[i] - oriVals[i]) > 1e-6) {
        const x = (i / (nSamples - 1)) * w;
        ctx.fillRect(x - 1, h - 6, 2.5, 6);
      }
    }
  }, [sliceData, dataType, byteOrder, elemSize, maps, oriByteShift, resizeTick]);

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!sliceData || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const nSamples = Math.floor(sliceData.active.length / elemSize);
    const idx = Math.min(nSamples - 1, Math.floor(relX * nSamples));
    const addr = sliceData.offset + idx * elemSize;
    const modVal = readValueAt(sliceData.active, idx * elemSize, dataType, byteOrder) ?? 0;
    const oriVal =
      readValueAt(sliceData.compare, idx * elemSize + oriByteShift, dataType, byteOrder) ?? modVal;
    const mapHit =
      maps.find((m) => {
        const mLen = m.rows * m.cols * dataTypeByteSize(m.data_type);
        return addr >= m.address && addr < m.address + mLen;
      }) ?? null;
    setHoverInfo({ address: addr, modVal, oriVal, mapHit });
  };

  const handleCanvasClick = () => {
    if (hoverInfo?.mapHit) {
      onSelectMap(hoverInfo.mapHit);
    }
  };

  const jumpDiff = (dir: -1 | 1) => {
    if (diffs.length === 0) return;
    if (dir === 1) {
      const next = diffs.find((d) => d.start > currentOffset + 16) ?? diffs[0];
      onChangeOffset(Math.max(0, next.start - 64));
    } else {
      const prev = [...diffs].reverse().find((d) => d.start < currentOffset - 16) ?? diffs[diffs.length - 1];
      onChangeOffset(Math.max(0, prev.start - 64));
    }
  };

  return (
    <div className="oscilloscope-panel">
      <div className="osc-toolbar">
        <div className="osc-group">
          <span className="badge-ori">● ORI (Сток)</span>
          <span className="badge-mod">● MOD (Активная)</span>
          <span className="osc-addr">
            Окно: 0x{currentOffset.toString(16).toUpperCase().padStart(6, '0')} — 0x
            {Math.min(totalSize, currentOffset + byteSpan)
              .toString(16)
              .toUpperCase()
              .padStart(6, '0')}
          </span>
        </div>

        <div className="osc-group">
          <label>Масштаб X:</label>
          {[128, 256, 512, 1024, 2048, 4096].map((cnt) => (
            <button
              key={cnt}
              className={`btn-mini ${samplesCount === cnt ? 'active' : ''}`}
              onClick={() => setSamplesCount(cnt)}
            >
              {cnt}w
            </button>
          ))}
          <button className="btn-mini" onClick={() => jumpDiff(-1)} title="Предыдущее отличие от ORI">
            ◀ Пред. Δ
          </button>
          <button className="btn-mini" onClick={() => jumpDiff(1)} title="Следующее отличие от ORI">
            След. Δ ▶ ({diffs.length})
          </button>
          <label style={{ marginLeft: 6 }}>Сдвиг ORI:</label>
          <input
            type="number"
            step={elemSize}
            value={oriByteShift}
            onChange={(e) => setOriByteShift(Number(e.target.value) || 0)}
            className="input-compact"
            style={{ width: 66 }}
            title="Сдвиг выравнивания стока ORI в байтах"
          />
        </div>
      </div>

      <div className="osc-canvas-box">
        <canvas
          ref={canvasRef}
          className="osc-canvas"
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoverInfo(null)}
          onClick={handleCanvasClick}
        />
      </div>

      <div className="osc-footer">
        <input
          type="range"
          min={0}
          max={Math.max(0, totalSize - byteSpan)}
          step={Math.max(2, elemSize * 16)}
          value={Math.min(currentOffset, Math.max(0, totalSize - byteSpan))}
          onChange={(e) => onChangeOffset(Number(e.target.value))}
          className="osc-slider"
        />
        <div className="osc-readout">
          {hoverInfo ? (
            <>
              <span>
                Адрес: <strong>0x{hoverInfo.address.toString(16).toUpperCase().padStart(6, '0')}</strong>
              </span>
              <span>ORI: {hoverInfo.oriVal}</span>
              <span>MOD: {hoverInfo.modVal}</span>
              <span className={hoverInfo.modVal !== hoverInfo.oriVal ? 'diff-pos' : ''}>
                Δ: {(hoverInfo.modVal - hoverInfo.oriVal).toFixed(dataType === 'f32' ? 3 : 0)}
              </span>
              {hoverInfo.mapHit && (
                <span className="map-hit-pill">Карта: {hoverInfo.mapHit.name} (клик — открыть)</span>
              )}
            </>
          ) : (
            <span>Наведите курсор на осциллограмму для просмотра точных значений ORI / MOD и границ карт</span>
          )}
        </div>
      </div>
    </div>
  );
};

