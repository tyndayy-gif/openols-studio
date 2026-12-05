import React, { useRef, useState } from 'react';
import { api } from '../api';
import type { ByteOrder, DataType, MapDefinition, SearchHit } from '../types';

interface SearchModalProps {
  projectId: string;
  defaultDataType: DataType;
  defaultByteOrder: ByteOrder;
  maps: MapDefinition[];
  onJumpTo: (address: number, targetTab: 'dual_compare' | 'hex' | 'scope_2d') => void;
  onOpenMap: (map: MapDefinition) => void;
  onClose: () => void;
}

type SearchMode = 'dtc' | 'values' | 'hex' | 'ascii';

export const SearchModal: React.FC<SearchModalProps> = ({
  projectId,
  defaultDataType,
  defaultByteOrder,
  maps,
  onJumpTo,
  onOpenMap,
  onClose,
}) => {
  const tplFilesRef = useRef<HTMLInputElement | null>(null);
  const [mode, setMode] = useState<SearchMode>('dtc');
  const [query, setQuery] = useState<string>('53324');
  const [skipBytes, setSkipBytes] = useState<number>(0);
  const [dataType, setDataType] = useState<DataType>(defaultDataType);
  const [byteOrder, setByteOrder] = useState<ByteOrder>(defaultByteOrder);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searched, setSearched] = useState<boolean>(false);
  const [dragActive, setDragActive] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');

  const runSearch = async (
    e?: React.FormEvent,
    overrideMode?: SearchMode,
    overrideQuery?: string
  ) => {
    if (e) e.preventDefault();
    const activeMode = overrideMode ?? mode;
    const activeQuery = (overrideQuery ?? query).trim();
    if (!activeQuery) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const res = await api.searchFirmware(projectId, {
        query: activeQuery,
        mode: activeMode,
        data_type: dataType,
        byte_order: byteOrder,
        max_hits: 200,
        skip_bytes: Math.max(0, Math.min(256, skipBytes)),
      });
      setHits(res);
      setSearched(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const applyPreset = (m: SearchMode, q: string, dt?: DataType) => {
    setMode(m);
    setQuery(q);
    if (dt) setDataType(dt);
    void runSearch(undefined, m, q);
  };

  // WinOLS 5.97 feature: Load multiple pattern template files at once (button + Drag & Drop)
  const loadTemplateFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const patterns: string[] = [];
    for (const f of Array.from(fileList).slice(0, 6)) {
      const buf = new Uint8Array(await f.arrayBuffer());
      const asText = new TextDecoder('utf-8', { fatal: false }).decode(buf.slice(0, 256)).trim();
      if (/^[0-9a-fA-F?\s,\-/]+$/.test(asText) && asText.length >= 2) {
        patterns.push(asText.replace(/\s+/g, ' '));
      } else {
        const hexPreview = Array.from(buf.slice(0, 16))
          .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
          .join(' ');
        if (hexPreview) patterns.push(hexPreview);
      }
    }
    if (patterns.length > 0) {
      const combined = patterns.join(' / ');
      setMode('hex');
      setQuery(combined);
      void runSearch(undefined, 'hex', combined);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card wide"
        style={{ width: 920 }}
        onClick={(e) => e.stopPropagation()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          void loadTemplateFiles(e.dataTransfer.files);
        }}
      >
        <div className="modal-header-row">
          <h3>Поиск последовательностей (SearchByteSequence): DTC • Числа • SkipBytes • Шаблоны</h3>
          <button className="btn btn-danger" onClick={onClose}>
            ✕ Закрыть
          </button>
        </div>

        <input
          ref={tplFilesRef}
          type="file"
          multiple
          accept=".pat,.hex,.txt,.bin"
          style={{ display: 'none' }}
          onChange={(e) => {
            void loadTemplateFiles(e.target.files);
            e.target.value = '';
          }}
        />

        <div className="toolbar-group" style={{ justifyContent: 'space-between' }}>
          <div className="toolbar-group">
            {(
              [
                ['dtc', 'Коды ошибок DTC (P0xxx)'],
                ['values', 'Числа / Массивы (8/16/32-bit)'],
                ['hex', 'HEX с маской ?? и альтернативой /'],
                ['ascii', 'ASCII-строки'],
              ] as [SearchMode, string][]
            ).map(([m, lbl]) => (
              <button
                key={m}
                type="button"
                className={`btn-mini ${mode === m ? 'active' : ''}`}
                onClick={() => {
                  setMode(m);
                  setErrorMsg('');
                }}
              >
                {lbl}
              </button>
            ))}
          </div>

          <button
            type="button"
            className={`btn-mini ${dragActive ? 'active' : ''}`}
            onClick={() => tplFilesRef.current?.click()}
            title="Выбрать сразу несколько файлов шаблонов или перетащить их мышью в это окно"
          >
            📂 Шаблоны поиска (Мультивыбор / Drag&amp;Drop)
          </button>
        </div>

        <div className="toolbar-group">
          <span className="tool-lbl">Пресеты:</span>
          <button type="button" className="btn-mini" onClick={() => applyPreset('values', '2300 / 2500', 'u16')}>
            SVBL 2300 / 2500
          </button>
          <button type="button" className="btn-mini" onClick={() => applyPreset('values', '53324', 'u16')}>
            Ось Bosch MAP (53324)
          </button>
          <button type="button" className="btn-mini" onClick={() => applyPreset('dtc', 'P0400 / P0401')}>
            DTC P0400 / P0401
          </button>
          <button type="button" className="btn-mini" onClick={() => applyPreset('hex', '00 01 ?? 01 / 04 00')}>
            HEX альт. маска (/)
          </button>
          <button type="button" className="btn-mini" onClick={() => applyPreset('ascii', '1037')}>
            ASCII &quot;1037&quot;
          </button>
        </div>

        {errorMsg && <div className="error-banner">{errorMsg}</div>}

        <form onSubmit={runSearch} className="modal-section-box">
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              className="input-ctrl mono"
              style={{ flex: 1, minWidth: 230 }}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                mode === 'dtc'
                  ? 'P0400 / P0234 (альтернативы через /)'
                  : mode === 'values'
                  ? '2300 или 800 1000 1250 (поддержка запятой и /)'
                  : mode === 'hex'
                  ? 'AA 11 ?? BB / 11 AA (альтернативы через /)'
                  : '0281010590 / EDC15'
              }
            />

            {(mode === 'values' || mode === 'hex') && (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5 }}>
                <span className="tool-lbl">SkipBytes:</span>
                <input
                  type="number"
                  min={0}
                  max={256}
                  className="input-compact"
                  style={{ width: 58, textAlign: 'right' }}
                  value={skipBytes}
                  onChange={(e) => setSkipBytes(Math.max(0, parseInt(e.target.value, 10) || 0))}
                  title="Пропуск байтов между элементами структуры (защищён от зацикливания и сбоя координат)"
                />
              </label>
            )}

            {(mode === 'values' || mode === 'dtc') && (
              <>
                {mode === 'values' && (
                  <select
                    className="select-ctrl"
                    value={dataType}
                    onChange={(e) => setDataType(e.target.value as DataType)}
                  >
                    <option value="u8">8-bit (u8)</option>
                    <option value="i8">8-bit Signed (i8)</option>
                    <option value="u16">16-bit (u16)</option>
                    <option value="i16">16-bit Signed (i16)</option>
                    <option value="u32">32-bit (u32)</option>
                    <option value="f32">Float32</option>
                  </select>
                )}
                <select
                  className="select-ctrl"
                  value={byteOrder}
                  onChange={(e) => setByteOrder(e.target.value as ByteOrder)}
                >
                  <option value="lohi">LoHi (LE)</option>
                  <option value="hilo">HiLo (BE)</option>
                </select>
              </>
            )}

            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Поиск...' : 'Найти'}
            </button>
          </div>
        </form>

        <div style={{ maxHeight: 340, overflowY: 'auto' }}>
          {searched && hits.length === 0 ? (
            <div className="empty-sidebar-hint">Совпадений в активной версии прошивки не найдено.</div>
          ) : (
            hits.length > 0 && (
              <table className="cs-table">
                <thead>
                  <tr>
                    <th style={{ textAlign: 'right' }}>Адрес</th>
                    <th style={{ textAlign: 'right' }}>Позиция</th>
                    <th>Совпадение</th>
                    <th>HEX-контекст</th>
                    <th>ID Карты (Перекрытия)</th>
                    <th>Перейти</th>
                  </tr>
                </thead>
                <tbody>
                  {hits.map((h) => (
                    <tr key={h.address}>
                      <td className="mono" style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                        <strong>0x{h.address.toString(16).toUpperCase().padStart(6, '0')}</strong>
                        {h.is_modified_vs_ori && (
                          <span className="pill-invalid" style={{ marginLeft: 5 }}>
                            MOD
                          </span>
                        )}
                      </td>
                      <td className="mono" style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: '#93c5fd' }}>
                        {h.map_position || `+${h.length_bytes}B`}
                      </td>
                      <td className="mono">{h.matched_text}</td>
                      <td className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {h.context_hex}
                      </td>
                      <td>
                        {h.map_name ? (
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                            <button
                              className="row-map-chip"
                              onClick={() => {
                                const m = maps.find((item) => item.id === h.map_id);
                                if (m) {
                                  onOpenMap(m);
                                  onClose();
                                }
                              }}
                            >
                              {h.map_name}
                            </button>
                            {(h.overlapping_maps?.length ?? 0) > 1 && (
                              <span
                                className="map-meta-tag"
                                title={`Перекрывающиеся карты: ${h.overlapping_maps?.join(' | ')}`}
                              >
                                +{(h.overlapping_maps?.length ?? 1) - 1} перекрыт.
                              </span>
                            )}
                          </div>
                        ) : (
                          <span style={{ color: 'var(--text-muted)' }}>—</span>
                        )}
                      </td>
                      <td>
                        <div className="toolbar-group">
                          <button
                            className="btn-mini active"
                            onClick={() => {
                              onJumpTo(h.address, 'dual_compare');
                              onClose();
                            }}
                          >
                            A‖B
                          </button>
                          <button
                            className="btn-mini"
                            onClick={() => {
                              onJumpTo(h.address, 'hex');
                              onClose();
                            }}
                          >
                            Hex
                          </button>
                          <button
                            className="btn-mini"
                            onClick={() => {
                              onJumpTo(h.address, 'scope_2d');
                              onClose();
                            }}
                          >
                            2D
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          )}
        </div>
      </div>
    </div>
  );
};
