import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type {
  AxisSource,
  ByteOrder,
  DataType,
  MapDefinition,
  MatrixLayout,
  ProjectSummary,
} from '../types';

function parseSignedHexOrDec(raw: string): number {
  const s = raw.trim();
  if (!s) return 0;
  const neg = s.startsWith('-');
  const clean = s.replace(/^[+-]/, '').trim();
  const mag = clean.toLowerCase().startsWith('0x')
    ? parseInt(clean.slice(2), 16)
    : /^[0-9a-f]+$/i.test(clean) && /[a-f]/i.test(clean)
    ? parseInt(clean, 16)
    : parseInt(clean, 10);
  if (Number.isNaN(mag)) return NaN;
  return neg ? -mag : mag;
}

function parseHexAddr(raw: string): number {
  const s = raw.trim().replace(/^0x/i, '');
  if (!s) return NaN;
  return parseInt(s, 16);
}

/* ============================================================================
 * 1. Импорт и экспорт Map Pack (.KP / .CSV / .A2L / Damos .DAM / .XDF / .JSON)
 *    По видео Academy ChipTuning «Все о WinOls. Карты и mappack»
 * ============================================================================ */
interface DefinitionsModalProps {
  projectId: string;
  samplesDir?: string;
  initialFile?: File | null;
  selectedMapId?: string | null;
  onImported: (maps: MapDefinition[]) => void;
  onClose: () => void;
}

export const DefinitionsModal: React.FC<DefinitionsModalProps> = ({
  projectId,
  samplesDir,
  initialFile = null,
  selectedMapId = null,
  onImported,
  onClose,
}) => {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(initialFile);
  const [offsetText, setOffsetText] = useState<string>('0x0');
  const [namePrefix, setNamePrefix] = useState<string>('');
  const [avoidDuplicates, setAvoidDuplicates] = useState<boolean>(true);
  const [ignoreAxis, setIgnoreAxis] = useState<boolean>(false);
  const [ignoreTexts, setIgnoreTexts] = useState<boolean>(false);
  const [replaceExisting, setReplaceExisting] = useState<boolean>(false);

  // WinOLS "Export maps" options
  const [exportScope, setExportScope] = useState<'all' | 'modified' | 'selected'>('all');
  const [inc1d, setInc1d] = useState<boolean>(true);
  const [inc2d, setInc2d] = useState<boolean>(true);
  const [inc3d, setInc3d] = useState<boolean>(true);
  const [csvCols, setCsvCols] = useState<Record<string, boolean>>({
    address: true,
    name: true,
    id: true,
    size: true,
    comment: true,
    category: false,
    unit: false,
  });

  const [busy, setBusy] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');

  useEffect(() => {
    if (initialFile) setSelectedFile(initialFile);
  }, [initialFile]);

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      setErrorMsg('Выберите файл описания (.kp, .csv, .a2l, .dam, .xdf, .dcm или .json).');
      return;
    }
    const parsedOffset = parseSignedHexOrDec(offsetText);
    if (Number.isNaN(parsedOffset)) {
      setErrorMsg('Некорректный формат сдвига адреса (примеры: 0, +0x1000, -0x800, 4096).');
      return;
    }
    setBusy(true);
    setErrorMsg('');
    try {
      const maps = await api.importDefinitions(projectId, selectedFile, parsedOffset, replaceExisting, {
        namePrefix,
        avoidDuplicates,
        ignoreAxis,
        ignoreTexts,
      });
      onImported(maps);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const activeCsvCols = Object.entries(csvCols)
    .filter(([, checked]) => checked)
    .map(([col]) => col);

  const exportOpts = {
    scope: exportScope,
    selectedIds: exportScope === 'selected' && selectedMapId ? [selectedMapId] : [],
    include1d: inc1d,
    include2d: inc2d,
    include3d: inc3d,
    csvCols: activeCsvCols,
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header-row">
          <h3>Map Pack (.KP / .CSV) • ASAM A2L • Damos (.DAM) • TunerPro (.XDF)</h3>
          <button className="btn-secondary" onClick={onClose}>
            ✕ Закрыть
          </button>
        </div>

        <p className="muted-note">
          Поддерживается экспорт и импорт <code>Map Pack (.KP)</code>, списков карт <code>.CSV</code>,
          промышленных <code>.A2L</code>, <code>Damos (.DAM)</code>, <code>INCA .DCM</code>,{' '}
          <code>TunerPro (.XDF)</code> и <code>.JSON</code>. Файл <code>.KP / .A2L / .CSV</code> можно
          также просто <strong>перетащить мышью (Drag &amp; Drop)</strong> прямо в окно проекта.
        </p>

        {samplesDir && (
          <div className="info-callout">
            Готовые тестовые файлы лежат в каталоге: <code>{samplesDir}</code> (а также в папке{' '}
            <code>samples/</code> корня проекта).
          </div>
        )}

        {errorMsg && <div className="error-banner">{errorMsg}</div>}

        <form
          onSubmit={handleImport}
          className="modal-section-box"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files?.[0];
            if (f) {
              setSelectedFile(f);
              setErrorMsg('');
            }
          }}
        >
          <h4>Импорт Map Pack / Damos / CSV (как в WinOLS)</h4>
          <input
            ref={fileRef}
            type="file"
            accept=".kp,.csv,.a2l,.dam,.damos,.dcm,.txt,.xdf,.xml,.json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              setSelectedFile(f);
              setErrorMsg('');
            }}
          />

          <div className="file-pick-row">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => fileRef.current?.click()}
            >
              Выбрать файл (.KP / .CSV / .A2L / .DAM / .XDF / .JSON)...
            </button>
            <span className="mono-badge">
              {selectedFile
                ? `${selectedFile.name} (${(selectedFile.size / 1024).toFixed(1)} KB)`
                : 'Перетащите файл сюда или выберите кнопкой'}
            </span>
          </div>

          <div className="form-grid" style={{ marginTop: 10 }}>
            <label className="form-field">
              <span>Сдвиг адресов (Offset, HEX или DEC):</span>
              <input
                className="input-ctrl mono"
                value={offsetText}
                onChange={(e) => setOffsetText(e.target.value)}
                placeholder="0x0, +0x1000, -0x800"
              />
            </label>

            <label className="form-field">
              <span>Префикс имени (Prefix, опционально):</span>
              <input
                className="input-ctrl"
                value={namePrefix}
                onChange={(e) => setNamePrefix(e.target.value)}
                placeholder="например: Imported_"
              />
            </label>
          </div>

          <div className="form-grid" style={{ marginTop: 8 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <label className="winols-chk">
                <input
                  type="checkbox"
                  checked={avoidDuplicates}
                  onChange={(e) => setAvoidDuplicates(e.target.checked)}
                />
                <span>Избегать дубликатов (Avoid duplicates)</span>
              </label>
              <div style={{ display: 'flex', gap: 14, paddingLeft: 22 }}>
                <label className="winols-chk" style={{ opacity: avoidDuplicates ? 1 : 0.5 }}>
                  <input
                    type="checkbox"
                    disabled={!avoidDuplicates}
                    checked={ignoreAxis}
                    onChange={(e) => setIgnoreAxis(e.target.checked)}
                  />
                  <span>Игнорировать оси (Ignore axis)</span>
                </label>
                <label className="winols-chk" style={{ opacity: avoidDuplicates ? 1 : 0.5 }}>
                  <input
                    type="checkbox"
                    disabled={!avoidDuplicates}
                    checked={ignoreTexts}
                    onChange={(e) => setIgnoreTexts(e.target.checked)}
                  />
                  <span>Игнорировать тексты (Ignore texts)</span>
                </label>
              </div>
            </div>

            <label className="winols-chk" style={{ alignSelf: 'center' }}>
              <input
                type="checkbox"
                checked={replaceExisting}
                onChange={(e) => setReplaceExisting(e.target.checked)}
              />
              <span>Заменить текущие карты проекта (иначе — добавить)</span>
            </label>
          </div>

          <div className="modal-actions">
            <button type="submit" className="btn-primary" disabled={busy || !selectedFile}>
              {busy ? 'Импорт и разбор...' : 'Импортировать Map Pack'}
            </button>
          </div>
        </form>

        <div className="modal-section-box">
          <h4>Экспорт Map Pack / Списка карт (как в WinOLS «Export maps»)</h4>
          <div className="form-grid" style={{ marginBottom: 10 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <span style={{ fontSize: 11.5, color: '#94a3b8', fontWeight: 600 }}>
                Какие карты экспортировать:
              </span>
              <label className="winols-chk">
                <input
                  type="radio"
                  name="exp-scope"
                  checked={exportScope === 'all'}
                  onChange={() => setExportScope('all')}
                />
                <span>Все карты (All maps)</span>
              </label>
              <label className="winols-chk">
                <input
                  type="radio"
                  name="exp-scope"
                  checked={exportScope === 'modified'}
                  onChange={() => setExportScope('modified')}
                />
                <span>Только с изменениями (All maps that contain changes)</span>
              </label>
              <label className="winols-chk" style={{ opacity: selectedMapId ? 1 : 0.5 }}>
                <input
                  type="radio"
                  name="exp-scope"
                  disabled={!selectedMapId}
                  checked={exportScope === 'selected'}
                  onChange={() => setExportScope('selected')}
                />
                <span>Только выбранная карта (Selected map)</span>
              </label>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <span style={{ fontSize: 11.5, color: '#94a3b8', fontWeight: 600 }}>
                Типы карт (Map types):
              </span>
              <label className="winols-chk">
                <input type="checkbox" checked={inc1d} onChange={(e) => setInc1d(e.target.checked)} />
                <span>Одиночные значения (1D / Single values)</span>
              </label>
              <label className="winols-chk">
                <input type="checkbox" checked={inc2d} onChange={(e) => setInc2d(e.target.checked)} />
                <span>Одномерные кривые (2D / One-dimensional)</span>
              </label>
              <label className="winols-chk">
                <input type="checkbox" checked={inc3d} onChange={(e) => setInc3d(e.target.checked)} />
                <span>Двумерные таблицы (3D / Two-dimensional)</span>
              </label>
            </div>
          </div>

          <div style={{ marginBottom: 10 }}>
            <span style={{ fontSize: 11.5, color: '#94a3b8', fontWeight: 600, display: 'block', marginBottom: 4 }}>
              Колонки (только для CSV):
            </span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
              {(
                [
                  ['address', 'Address'],
                  ['name', 'Name'],
                  ['id', 'Id'],
                  ['size', 'Size'],
                  ['comment', 'Comment'],
                  ['category', 'Folder'],
                  ['unit', 'Unit'],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="winols-chk">
                  <input
                    type="checkbox"
                    checked={Boolean(csvCols[key])}
                    onChange={(e) => setCsvCols((prev) => ({ ...prev, [key]: e.target.checked }))}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="toolbar-group">
            <a
              className="btn btn-primary"
              href={api.getExportDefsUrl(projectId, 'kp', exportOpts)}
              download
            >
              ⬇ Экспорт Map Pack (.KP)
            </a>
            <a
              className="btn btn-secondary"
              href={api.getExportDefsUrl(projectId, 'csv', exportOpts)}
              download
            >
              ⬇ Список карт (.CSV)
            </a>
            <a
              className="btn btn-secondary"
              href={api.getExportDefsUrl(projectId, 'xdf', exportOpts)}
              download
            >
              ⬇ TunerPro (.XDF)
            </a>
            <a
              className="btn btn-secondary"
              href={api.getExportDefsUrl(projectId, 'json', exportOpts)}
              download
            >
              ⬇ MapPack (.JSON)
            </a>
          </div>
        </div>
      </div>
    </div>
  );
};

/* ============================================================================
 * 2. Управление версиями прошивки, перенос дельт и безопасный экспорт дампа
 * ============================================================================ */
interface ExportAndVersionsModalProps {
  project: ProjectSummary;
  onChanged: () => Promise<void> | void;
  onClose: () => void;
}

export const ExportAndVersionsModal: React.FC<ExportAndVersionsModalProps> = ({
  project,
  onChanged,
  onClose,
}) => {
  const verFileRef = useRef<HTMLInputElement | null>(null);
  const [newVerName, setNewVerName] = useState<string>(`Stage ${project.versions.length}`);
  const [newVerDesc, setNewVerDesc] = useState<string>('Рабочая калибровка');
  const [sourceVerId, setSourceVerId] = useState<string>(project.active_version_id);
  const [importVerFile, setImportVerFile] = useState<File | null>(null);

  const nonOriAndNonActive = project.versions.filter(
    (v) => v.id !== 'ori' && v.id !== project.active_version_id
  );
  const [deltaSrcId, setDeltaSrcId] = useState<string>(
    nonOriAndNonActive[0]?.id ?? project.versions[0]?.id ?? 'ori'
  );
  const [deltaMode, setDeltaMode] = useState<'absolute_diff' | 'overwrite'>('absolute_diff');

  const [autoFixCs, setAutoFixCs] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');

  const handleCreateVersion = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg('');
    try {
      await api.createVersion(
        project.id,
        newVerName.trim() || 'New Mod',
        newVerDesc.trim(),
        sourceVerId,
        importVerFile ?? undefined
      );
      setImportVerFile(null);
      await onChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSwitch = async (vid: string) => {
    setBusy(true);
    setErrorMsg('');
    try {
      await api.switchVersion(project.id, vid);
      await onChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeltaTransfer = async () => {
    if (project.active_version_id === 'ori') {
      setErrorMsg('Эталонная версия ORI защищена от записи. Сначала переключитесь на рабочую версию.');
      return;
    }
    setBusy(true);
    setErrorMsg('');
    try {
      await api.transferDeltas(project.id, deltaSrcId, deltaMode);
      await onChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const triggerExport = (fmt: 'bin' | 'hex' | 's19') => {
    const url = api.getExportUrl(project.id, fmt, autoFixCs);
    const link = document.createElement('a');
    link.href = url;
    link.download = '';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    if (autoFixCs && project.active_version_id !== 'ori') {
      setTimeout(() => {
        void onChanged();
      }, 600);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header-row">
          <h3>Экспорт прошивки и управление версиями проекта</h3>
          <button className="btn-secondary" onClick={onClose}>
            ✕ Закрыть
          </button>
        </div>

        {errorMsg && <div className="error-banner">{errorMsg}</div>}

        <div className="modal-section-box">
          <h4>Безопасный экспорт активной версии во флешер</h4>
          <p className="muted-note" style={{ marginBottom: 8 }}>
            Перед экспортом проверяется целостность идентификаторов <code>HW / SW</code> и при
            включённой опции автоматически пересчитываются все секторные контрольные суммы.
          </p>
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              cursor: 'pointer',
              marginBottom: 10,
            }}
          >
            <input
              type="checkbox"
              checked={autoFixCs}
              onChange={(e) => setAutoFixCs(e.target.checked)}
            />
            <span>Автоматически исправить контрольные суммы при выгрузке (рекомендуется)</span>
          </label>
          <div className="toolbar-group">
            <button className="btn btn-primary" onClick={() => triggerExport('bin')}>
              ⬇ Скачать Raw Binary (.BIN)
            </button>
            <button className="btn btn-secondary" onClick={() => triggerExport('hex')}>
              ⬇ Скачать Intel HEX (.HEX)
            </button>
            <button className="btn btn-secondary" onClick={() => triggerExport('s19')}>
              ⬇ Скачать Motorola S-Record (.S19)
            </button>
            <a className="btn" href={api.getProjectsExportUrl('csv')} download>
              📋 Реестр проектов (.CSV)
            </a>
            <a className="btn" href={api.getProjectsExportUrl('json')} download>
              📋 Реестр проектов (.JSON)
            </a>
          </div>
        </div>

        <div className="modal-section-box">
          <h4>Версии прошивки в проекте ({project.versions.length})</h4>
          <table className="cs-table">
            <thead>
              <tr>
                <th>Версия</th>
                <th>Описание</th>
                <th>Отличий от ORI</th>
                <th>SHA-256</th>
                <th>Действие</th>
              </tr>
            </thead>
            <tbody>
              {project.versions.map((v) => {
                const isAct = v.id === project.active_version_id;
                return (
                  <tr key={v.id}>
                    <td>
                      <strong>{v.name}</strong>
                    </td>
                    <td style={{ color: 'var(--text-muted)' }}>{v.description || '—'}</td>
                    <td className="mono">
                      {v.id === 'ori' ? 'Эталон (0 B)' : `${v.modified_bytes_count} B`}
                    </td>
                    <td className="mono">{v.sha256}</td>
                    <td>
                      {isAct ? (
                        <span className="pill-valid">Активна</span>
                      ) : (
                        <button
                          className="btn-mini"
                          disabled={busy}
                          onClick={() => handleSwitch(v.id)}
                        >
                          Сделать активной
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="form-grid">
          <form onSubmit={handleCreateVersion} className="modal-section-box">
            <h4>Создать новую версию / Загрузить MOD</h4>
            <div className="form-field">
              <label>Название версии:</label>
              <input
                className="input-ctrl"
                value={newVerName}
                onChange={(e) => setNewVerName(e.target.value)}
                required
              />
            </div>
            <div className="form-field">
              <label>Комментарий:</label>
              <input
                className="input-ctrl"
                value={newVerDesc}
                onChange={(e) => setNewVerDesc(e.target.value)}
              />
            </div>
            <div className="form-field">
              <label>Клонировать на базе версии:</label>
              <select
                className="select-ctrl"
                value={sourceVerId}
                onChange={(e) => setSourceVerId(e.target.value)}
                disabled={!!importVerFile}
              >
                {project.versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field">
              <label>Или импортировать готовый файл тюна (.bin/.hex/.s19):</label>
              <input
                ref={verFileRef}
                type="file"
                accept=".bin,.ori,.mod,.hex,.s19,.srec"
                style={{ display: 'none' }}
                onChange={(e) => setImportVerFile(e.target.files?.[0] ?? null)}
              />
              <div className="file-pick-row">
                <button
                  type="button"
                  className="btn-mini"
                  onClick={() => verFileRef.current?.click()}
                >
                  Выбрать файл...
                </button>
                <span className="mono" style={{ fontSize: 11 }}>
                  {importVerFile ? importVerFile.name : 'без внешнего файла'}
                </span>
                {importVerFile && (
                  <button
                    type="button"
                    className="btn-mini"
                    onClick={() => setImportVerFile(null)}
                  >
                    ✕
                  </button>
                )}
              </div>
            </div>
            <button type="submit" className="btn-primary" disabled={busy}>
              + Создать версию
            </button>
          </form>

          <div className="modal-section-box">
            <h4>Перенос изменений (Delta Transfer)</h4>
            <p className="muted-note">
              Переносит дельту <code>(Источник − ORI)</code> или копирует байты из выбранной версии в
              текущую активную рабочую версию.
            </p>
            <div className="form-field">
              <label>Версия-источник калибровок:</label>
              <select
                className="select-ctrl"
                value={deltaSrcId}
                onChange={(e) => setDeltaSrcId(e.target.value)}
              >
                {project.versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field">
              <label>Режим переноса:</label>
              <select
                className="select-ctrl"
                value={deltaMode}
                onChange={(e) => setDeltaMode(e.target.value as 'absolute_diff' | 'overwrite')}
              >
                <option value="absolute_diff">Прибавить разницу (Source − ORI)</option>
                <option value="overwrite">Прямая перезапись байтов</option>
              </select>
            </div>
            <button
              type="button"
              className="btn-secondary"
              disabled={busy || project.active_version_id === 'ori'}
              onClick={handleDeltaTransfer}
            >
              Применить перенос в активную версию
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

/* ============================================================================
 * 3. WinOLS-окно «Свойство для...» (Карта | X-Ось | Y-Ось | Комментарий | Tools)
 * ============================================================================ */
interface MapPropertiesModalProps {
  projectId: string;
  mapDef: MapDefinition;
  cursorAddress?: number;
  allMaps?: MapDefinition[];
  onSaved: (updated: MapDefinition) => void;
  onDeleted: (mapId: string) => void;
  onClose: () => void;
}

type WinOlsDataOrg =
  | '8bit'
  | '16lohi'
  | '16hilo'
  | '32lohi'
  | '32hilo'
  | 'f32lohi'
  | 'f32hilo';

function toDataOrg(dt: DataType, bo: ByteOrder): WinOlsDataOrg {
  if (dt === 'u8' || dt === 'i8') return '8bit';
  if (dt === 'u16' || dt === 'i16') return bo === 'hilo' ? '16hilo' : '16lohi';
  if (dt === 'f32') return bo === 'hilo' ? 'f32hilo' : 'f32lohi';
  return bo === 'hilo' ? '32hilo' : '32lohi';
}

function fromDataOrg(org: WinOlsDataOrg, signed: boolean): { dt: DataType; bo: ByteOrder } {
  switch (org) {
    case '8bit':
      return { dt: signed ? 'i8' : 'u8', bo: 'lohi' };
    case '16lohi':
      return { dt: signed ? 'i16' : 'u16', bo: 'lohi' };
    case '16hilo':
      return { dt: signed ? 'i16' : 'u16', bo: 'hilo' };
    case '32lohi':
      return { dt: signed ? 'i32' : 'u32', bo: 'lohi' };
    case '32hilo':
      return { dt: signed ? 'i32' : 'u32', bo: 'hilo' };
    case 'f32lohi':
      return { dt: 'f32', bo: 'lohi' };
    case 'f32hilo':
      return { dt: 'f32', bo: 'hilo' };
  }
}

function elemSizeFromOrg(org: WinOlsDataOrg): number {
  if (org === '8bit') return 1;
  if (org === '16lohi' || org === '16hilo') return 2;
  return 4;
}

function dtypeRangeFromOrg(org: WinOlsDataOrg, signed: boolean): [number, number] {
  if (org === '8bit') return signed ? [-128, 127] : [0, 255];
  if (org === '16lohi' || org === '16hilo') return signed ? [-32768, 32767] : [0, 65535];
  if (org === 'f32lohi' || org === 'f32hilo') return [-99999, 99999];
  return signed ? [-2147483648, 2147483647] : [0, 4294967295];
}

const QUICK_MAP_NAMES = [
  'Driver Wish',
  'Torque Limiter',
  'Smoke Limiter (MAF)',
  'Boost Target',
  'Boost Limiter (SVBL)',
  'Rail Pressure',
  'Start of Injection (SOI)',
  'Injection Duration',
  'EGR Hysteresis / Map',
  'Lambda / AFR Target',
  'Ignition Timing (KFZW)',
  'DTC Table (P-Codes)',
  'DTC Mask Switches',
];

const QUICK_UNITS = ['mg/str', 'Nm', 'mbar', 'bar', '°C', '%', 'rpm', '°KW', 'ms', 'kg/h', 'V', 'λ', '-'];

const MAP_PROPS_CLIPBOARD_KEY = 'openols_map_props_clipboard_v1';

export const MapPropertiesModal: React.FC<MapPropertiesModalProps> = ({
  projectId,
  mapDef,
  cursorAddress,
  allMaps = [],
  onSaved,
  onDeleted,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<'map' | 'xaxis' | 'yaxis' | 'comment' | 'tools'>('map');
  const [showHelp, setShowHelp] = useState(false);

  // Draggable window position (so user can drag properties aside to see the map behind, like WinOLS)
  const [dragPos, setDragPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const onTitleMouseDown = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button')) return;
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: dragPos.x,
      origY: dragPos.y,
    };
    const onMove = (ev: MouseEvent) => {
      if (!dragRef.current) return;
      setDragPos({
        x: dragRef.current.origX + (ev.clientX - dragRef.current.startX),
        y: dragRef.current.origY + (ev.clientY - dragRef.current.startY),
      });
    };
    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // --- Map tab state ---
  const [name, setName] = useState(mapDef.name);
  const [category, setCategory] = useState(mapDef.category);
  const [description, setDescription] = useState(mapDef.description || '-');
  const [unit, setUnit] = useState(mapDef.unit || '-');
  const [signatureId, setSignatureId] = useState(mapDef.signature_id || '');
  const [skipBytesPerLine, setSkipBytesPerLine] = useState(String(mapDef.skip_bytes_per_line ?? 0));
  const [addrHex, setAddrHex] = useState(mapDef.address.toString(16).toUpperCase());
  const [mapType, setMapType] = useState<'1' | '2' | '3'>(String(mapDef.dimensions) as '1' | '2' | '3');
  const [cols, setCols] = useState(String(mapDef.cols));
  const [rows, setRows] = useState(String(mapDef.rows));
  const [dataOrg, setDataOrg] = useState<WinOlsDataOrg>(toDataOrg(mapDef.data_type, mapDef.byte_order));
  const [signedFlag, setSignedFlag] = useState<boolean>(
    mapDef.show_sign || mapDef.data_type === 'i8' || mapDef.data_type === 'i16' || mapDef.data_type === 'i32'
  );
  const [skipBytes, setSkipBytes] = useState(String(mapDef.skip_bytes ?? 0));
  const [numberFormat, setNumberFormat] = useState<'decimal' | 'hex' | 'binary'>(
    mapDef.number_format === 'hex' ? 'hex' : mapDef.number_format === 'binary' ? 'binary' : 'decimal'
  );
  const [showDiff, setShowDiff] = useState<boolean>(Boolean(mapDef.show_diff));
  const [showOrig, setShowOrig] = useState<boolean>(Boolean(mapDef.show_orig));
  const [showPercent, setShowPercent] = useState<boolean>(Boolean(mapDef.show_percent));
  const [rightPanel, setRightPanel] = useState<'bars' | 'none'>(mapDef.right_panel || 'bars');

  const [minPhys, setMinPhys] = useState<string>(
    mapDef.min_phys !== null && mapDef.min_phys !== undefined ? String(mapDef.min_phys) : ''
  );
  const [maxPhys, setMaxPhys] = useState<string>(
    mapDef.max_phys !== null && mapDef.max_phys !== undefined ? String(mapDef.max_phys) : ''
  );

  const [useFactorOffset, setUseFactorOffset] = useState<boolean>(true);
  const [reciprocal, setReciprocal] = useState<boolean>(Boolean(mapDef.formula.reciprocal));
  const [factor, setFactor] = useState(String(mapDef.formula.factor));
  const [denominator, setDenominator] = useState(String(mapDef.formula.denominator ?? 1));
  const [offset, setOffset] = useState(String(mapDef.formula.offset));
  const [precision, setPrecision] = useState(String(mapDef.formula.precision));
  const [offsetMapId, setOffsetMapId] = useState<string>(mapDef.offset_map_id || '');
  const [layout, setLayout] = useState<MatrixLayout>(mapDef.layout);

  // --- X-Axis tab state ---
  const [xName, setXName] = useState(mapDef.x_axis.name);
  const [xDesc, setXDesc] = useState(mapDef.x_axis.description || '');
  const [xUnit, setXUnit] = useState(mapDef.x_axis.unit);
  const [xSigId, setXSigId] = useState(mapDef.x_axis.signature_id || '');
  const [xSource, setXSource] = useState<AxisSource>(mapDef.x_axis.source);
  const [xAddrHex, setXAddrHex] = useState(
    mapDef.x_axis.address !== null ? mapDef.x_axis.address.toString(16).toUpperCase() : ''
  );
  const [xOrg, setXOrg] = useState<WinOlsDataOrg>(
    toDataOrg(mapDef.x_axis.data_type || 'u16', mapDef.x_axis.byte_order || mapDef.byte_order)
  );
  const [xSigned, setXSigned] = useState<boolean>(
    mapDef.x_axis.data_type === 'i8' || mapDef.x_axis.data_type === 'i16' || mapDef.x_axis.data_type === 'i32'
  );
  const [xFactor, setXFactor] = useState(String(mapDef.x_axis.formula.factor));
  const [xDenom, setXDenom] = useState(String(mapDef.x_axis.formula.denominator ?? 1));
  const [xOffset, setXOffset] = useState(String(mapDef.x_axis.formula.offset));
  const [xRecip, setXRecip] = useState<boolean>(Boolean(mapDef.x_axis.formula.reciprocal));
  const [xPrecision, setXPrecision] = useState(String(mapDef.x_axis.formula.precision ?? 1));
  const [xReversed, setXReversed] = useState<boolean>(Boolean(mapDef.x_axis.reversed));
  const [xFixedText, setXFixedText] = useState(
    (mapDef.x_axis.fixed_values || []).join(', ')
  );

  // --- Y-Axis tab state ---
  const [yName, setYName] = useState(mapDef.y_axis.name);
  const [yDesc, setYDesc] = useState(mapDef.y_axis.description || '');
  const [yUnit, setYUnit] = useState(mapDef.y_axis.unit);
  const [ySigId, setYSigId] = useState(mapDef.y_axis.signature_id || '');
  const [ySource, setYSource] = useState<AxisSource>(mapDef.y_axis.source);
  const [yAddrHex, setYAddrHex] = useState(
    mapDef.y_axis.address !== null ? mapDef.y_axis.address.toString(16).toUpperCase() : ''
  );
  const [yOrg, setYOrg] = useState<WinOlsDataOrg>(
    toDataOrg(mapDef.y_axis.data_type || 'u16', mapDef.y_axis.byte_order || mapDef.byte_order)
  );
  const [ySigned, setYSigned] = useState<boolean>(
    mapDef.y_axis.data_type === 'i8' || mapDef.y_axis.data_type === 'i16' || mapDef.y_axis.data_type === 'i32'
  );
  const [yFactor, setYFactor] = useState(String(mapDef.y_axis.formula.factor));
  const [yDenom, setYDenom] = useState(String(mapDef.y_axis.formula.denominator ?? 1));
  const [yOffset, setYOffset] = useState(String(mapDef.y_axis.formula.offset));
  const [yRecip, setYRecip] = useState<boolean>(Boolean(mapDef.y_axis.formula.reciprocal));
  const [yPrecision, setYPrecision] = useState(String(mapDef.y_axis.formula.precision ?? 1));
  const [yReversed, setYReversed] = useState<boolean>(Boolean(mapDef.y_axis.reversed));
  const [yFixedText, setYFixedText] = useState(
    (mapDef.y_axis.fixed_values || []).join(', ')
  );

  // --- Comment & Tools tab state ---
  const [comment, setComment] = useState(mapDef.comment || '');
  const [dupsText, setDupsText] = useState(
    mapDef.duplicate_addresses.map((a) => `0x${a.toString(16).toUpperCase()}`).join(', ')
  );
  const [dataSource, setDataSource] = useState(mapDef.data_source || 'EPROM');

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');

  // Esc closes modal
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const stepAddress = (
    currentHex: string,
    deltaBytes: number,
    setter: (v: string) => void
  ) => {
    const parsed = parseHexAddr(currentHex);
    const base = Number.isNaN(parsed) ? 0 : parsed;
    const next = Math.max(0, base + deltaBytes);
    setter(next.toString(16).toUpperCase());
  };

  const applyQuickPreset = (preset: 'bar' | 'degC' | 'one' | 'pct' | 'fx' | 'rpm') => {
    setUseFactorOffset(true);
    setReciprocal(false);
    setDenominator('1');
    if (preset === 'bar') {
      setFactor('0.001');
      setOffset('0');
      setUnit('bar');
      setPrecision('3');
    } else if (preset === 'degC') {
      setFactor('0.1');
      setOffset('-273.1');
      setUnit('°C');
      setPrecision('1');
    } else if (preset === 'one') {
      setFactor('1');
      setOffset('0');
      setPrecision('0');
    } else if (preset === 'pct') {
      setFactor('0.01');
      setOffset('0');
      setUnit('%');
      setPrecision('1');
    } else if (preset === 'fx') {
      setFactor('0.01');
      setOffset('0');
      setUnit('mg/str');
      setPrecision('2');
    } else if (preset === 'rpm') {
      setFactor('1');
      setOffset('0');
      setUnit('rpm');
      setPrecision('0');
    }
  };

  const handleAutoRange = () => {
    const [rMin, rMax] = dtypeRangeFromOrg(dataOrg, signedFlag);
    const f = useFactorOffset ? parseFloat(factor.replace(',', '.')) || 1 : 1;
    const d = useFactorOffset ? parseFloat(denominator.replace(',', '.')) || 1 : 1;
    const o = useFactorOffset ? parseFloat(offset.replace(',', '.')) || 0 : 0;
    const eff = f / (Math.abs(d) > 1e-12 ? d : 1);
    const pMin = Number((rMin * eff + o).toFixed(2));
    const pMax = Number((rMax * eff + o).toFixed(2));
    setMinPhys(String(Math.min(pMin, pMax)));
    setMaxPhys(String(Math.max(pMin, pMax)));
  };

  const handleSwapAxes = () => {
    setCols(rows);
    setRows(cols);
    setXName(yName); setYName(xName);
    setXDesc(yDesc); setYDesc(xDesc);
    setXUnit(yUnit); setYUnit(xUnit);
    setXSigId(ySigId); setYSigId(xSigId);
    setXSource(ySource); setYSource(xSource);
    setXAddrHex(yAddrHex); setYAddrHex(xAddrHex);
    setXOrg(yOrg); setYOrg(xOrg);
    setXSigned(ySigned); setYSigned(xSigned);
    setXFactor(yFactor); setYFactor(xFactor);
    setXDenom(yDenom); setYDenom(xDenom);
    setXOffset(yOffset); setYOffset(xOffset);
    setXRecip(yRecip); setYRecip(xRecip);
    setXPrecision(yPrecision); setYPrecision(xPrecision);
    setXReversed(yReversed); setYReversed(xReversed);
    setXFixedText(yFixedText); setYFixedText(xFixedText);
    setInfoMsg('Оси X и Y поменяны местами.');
  };

  const buildUpdatedMap = (): MapDefinition | null => {
    const parsedAddr = parseHexAddr(addrHex);
    const nCols = Math.max(1, Math.min(1024, parseInt(cols, 10) || 1));
    const nRows = Math.max(1, Math.min(1024, parseInt(rows, 10) || 1));
    if (Number.isNaN(parsedAddr) || parsedAddr < 0) {
      setErrorMsg('Укажите корректный HEX-адрес начала данных карты.');
      return null;
    }

    const parsedXAddr = xSource === 'address' ? parseHexAddr(xAddrHex) : null;
    const parsedYAddr = ySource === 'address' ? parseHexAddr(yAddrHex) : null;
    if (xSource === 'address' && (parsedXAddr === null || Number.isNaN(parsedXAddr))) {
      setErrorMsg('Укажите корректный HEX-адрес оси X или переключите источник оси.');
      return null;
    }
    if (ySource === 'address' && (parsedYAddr === null || Number.isNaN(parsedYAddr))) {
      setErrorMsg('Укажите корректный HEX-адрес оси Y или переключите источник оси.');
      return null;
    }

    const dupAddrs = dupsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map(parseHexAddr)
      .filter((n) => !Number.isNaN(n) && n >= 0);

    const { dt: mapDt, bo: mapBo } = fromDataOrg(dataOrg, signedFlag);
    const { dt: xDt, bo: xBo } = fromDataOrg(xOrg, xSigned);
    const { dt: yDt, bo: yBo } = fromDataOrg(yOrg, ySigned);

    const dims: 1 | 2 | 3 =
      nRows === 1 && nCols === 1 ? 1 : nRows === 1 || nCols === 1 ? 2 : 3;

    const parseFixed = (txt: string) =>
      txt
        .split(/[\s,;]+/)
        .map((s) => parseFloat(s.replace(',', '.')))
        .filter((n) => !Number.isNaN(n));

    const parsedMin = minPhys.trim() !== '' ? parseFloat(minPhys.replace(',', '.')) : null;
    const parsedMax = maxPhys.trim() !== '' ? parseFloat(maxPhys.replace(',', '.')) : null;

    return {
      ...mapDef,
      name: name.trim() || mapDef.name,
      category: category.trim() || 'Uncategorized',
      description: description.trim(),
      unit: unit.trim(),
      dimensions: dims,
      address: parsedAddr,
      cols: nCols,
      rows: nRows,
      layout,
      data_type: mapDt,
      byte_order: mapBo,
      signature_id: signatureId.trim(),
      data_source: dataSource.trim(),
      skip_bytes: Math.max(0, parseInt(skipBytes, 10) || 0),
      skip_bytes_per_line: Math.max(0, parseInt(skipBytesPerLine, 10) || 0),
      number_format: numberFormat,
      show_sign: signedFlag,
      show_diff: showDiff,
      show_orig: showOrig,
      show_percent: showPercent,
      right_panel: rightPanel,
      comment,
      offset_map_id: offsetMapId || null,
      min_phys: parsedMin !== null && !Number.isNaN(parsedMin) ? parsedMin : null,
      max_phys: parsedMax !== null && !Number.isNaN(parsedMax) ? parsedMax : null,
      formula: {
        ...mapDef.formula,
        is_rational: false,
        factor: useFactorOffset ? parseFloat(factor.replace(',', '.')) || 1.0 : 1.0,
        denominator: useFactorOffset ? parseFloat(denominator.replace(',', '.')) || 1.0 : 1.0,
        offset: useFactorOffset ? parseFloat(offset.replace(',', '.')) || 0.0 : 0.0,
        reciprocal: useFactorOffset ? reciprocal : false,
        precision: Math.max(0, Math.min(6, parseInt(precision, 10) || 0)),
      },
      x_axis: {
        ...mapDef.x_axis,
        name: xName.trim() || 'Axis X',
        description: xDesc.trim(),
        unit: xUnit.trim(),
        signature_id: xSigId.trim(),
        length: nCols,
        source: xSource,
        address: parsedXAddr,
        data_type: xDt,
        byte_order: xBo,
        reversed: xReversed,
        fixed_values: xSource === 'fixed' ? parseFixed(xFixedText) : mapDef.x_axis.fixed_values,
        formula: {
          ...mapDef.x_axis.formula,
          is_rational: false,
          factor: parseFloat(xFactor.replace(',', '.')) || 1.0,
          denominator: parseFloat(xDenom.replace(',', '.')) || 1.0,
          offset: parseFloat(xOffset.replace(',', '.')) || 0.0,
          reciprocal: xRecip,
          precision: Math.max(0, Math.min(6, parseInt(xPrecision, 10) || 0)),
        },
      },
      y_axis: {
        ...mapDef.y_axis,
        name: yName.trim() || 'Axis Y',
        description: yDesc.trim(),
        unit: yUnit.trim(),
        signature_id: ySigId.trim(),
        length: nRows,
        source: ySource,
        address: parsedYAddr,
        data_type: yDt,
        byte_order: yBo,
        reversed: yReversed,
        fixed_values: ySource === 'fixed' ? parseFixed(yFixedText) : mapDef.y_axis.fixed_values,
        formula: {
          ...mapDef.y_axis.formula,
          is_rational: false,
          factor: parseFloat(yFactor.replace(',', '.')) || 1.0,
          denominator: parseFloat(yDenom.replace(',', '.')) || 1.0,
          offset: parseFloat(yOffset.replace(',', '.')) || 0.0,
          reciprocal: yRecip,
          precision: Math.max(0, Math.min(6, parseInt(yPrecision, 10) || 0)),
        },
      },
      duplicate_addresses: dupAddrs,
    };
  };

  const persistMap = async (closeAfter: boolean) => {
    const updated = buildUpdatedMap();
    if (!updated) return;
    setBusy(true);
    setErrorMsg('');
    setInfoMsg('');
    try {
      const res = await api.updateMapDef(projectId, mapDef.id, updated);
      onSaved(res);
      if (closeAfter) {
        onClose();
      } else {
        setInfoMsg('Изменения применены к карте.');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    void persistMap(true);
  };

  const handleCopyProps = () => {
    const updated = buildUpdatedMap();
    if (!updated) return;
    localStorage.setItem(MAP_PROPS_CLIPBOARD_KEY, JSON.stringify(updated));
    setInfoMsg('Свойства карты скопированы в буфер OpenOLS.');
  };

  const handlePasteProps = () => {
    const raw = localStorage.getItem(MAP_PROPS_CLIPBOARD_KEY);
    if (!raw) {
      setErrorMsg('Буфер свойств пуст. Сначала скопируйте свойства другой карты.');
      return;
    }
    try {
      const src = JSON.parse(raw) as MapDefinition;
      setUnit(src.unit || '-');
      setCols(String(src.cols));
      setRows(String(src.rows));
      setDataOrg(toDataOrg(src.data_type, src.byte_order));
      setSignedFlag(Boolean(src.show_sign || src.data_type.startsWith('i')));
      setSkipBytes(String(src.skip_bytes ?? 0));
      setSkipBytesPerLine(String(src.skip_bytes_per_line ?? 0));
      setNumberFormat(src.number_format === 'hex' ? 'hex' : src.number_format === 'binary' ? 'binary' : 'decimal');
      setFactor(String(src.formula.factor));
      setDenominator(String(src.formula.denominator ?? 1));
      setOffset(String(src.formula.offset));
      setReciprocal(Boolean(src.formula.reciprocal));
      setPrecision(String(src.formula.precision));
      setLayout(src.layout);
      setXUnit(src.x_axis.unit);
      setXFactor(String(src.x_axis.formula.factor));
      setXOffset(String(src.x_axis.formula.offset));
      setYUnit(src.y_axis.unit);
      setYFactor(String(src.y_axis.formula.factor));
      setYOffset(String(src.y_axis.formula.offset));
      setInfoMsg(`Свойства вставлены из «${src.name}» (адрес сохранён текущий).`);
    } catch {
      setErrorMsg('Не удалось прочитать буфер свойств.');
    }
  };

  const handleDelete = async () => {
    setBusy(true);
    try {
      await api.deleteMap(projectId, mapDef.id);
      onDeleted(mapDef.id);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  const renderAxisTab = (axisKind: 'X' | 'Y') => {
    const isX = axisKind === 'X';
    const aName = isX ? xName : yName;
    const setAName = isX ? setXName : setYName;
    const aDesc = isX ? xDesc : yDesc;
    const setADesc = isX ? setXDesc : setYDesc;
    const aUnit = isX ? xUnit : yUnit;
    const setAUnit = isX ? setXUnit : setYUnit;
    const aSigId = isX ? xSigId : ySigId;
    const setASigId = isX ? setXSigId : setYSigId;
    const aSource = isX ? xSource : ySource;
    const setASource = isX ? setXSource : setYSource;
    const aAddr = isX ? xAddrHex : yAddrHex;
    const setAAddr = isX ? setXAddrHex : setYAddrHex;
    const aOrg = isX ? xOrg : yOrg;
    const setAOrg = isX ? setXOrg : setYOrg;
    const aSigned = isX ? xSigned : ySigned;
    const setASigned = isX ? setXSigned : setYSigned;
    const aFactor = isX ? xFactor : yFactor;
    const setAFactor = isX ? setXFactor : setYFactor;
    const aDenom = isX ? xDenom : yDenom;
    const setADenom = isX ? setXDenom : setYDenom;
    const aOffset = isX ? xOffset : yOffset;
    const setAOffset = isX ? setXOffset : setYOffset;
    const aRecip = isX ? xRecip : yRecip;
    const setARecip = isX ? setXRecip : setYRecip;
    const aPrec = isX ? xPrecision : yPrecision;
    const setAPrec = isX ? setXPrecision : setYPrecision;
    const aRev = isX ? xReversed : yReversed;
    const setARev = isX ? setXReversed : setYReversed;
    const aFixed = isX ? xFixedText : yFixedText;
    const setAFixed = isX ? setXFixedText : setYFixedText;

    return (
      <div className="winols-prop-grid">
        <div className="winols-prop-row">
          <label>Имя оси {axisKind}:</label>
          <input className="input-ctrl" value={aName} onChange={(e) => setAName(e.target.value)} />
        </div>
        <div className="winols-prop-row">
          <label>Описание:</label>
          <input className="input-ctrl" value={aDesc} onChange={(e) => setADesc(e.target.value)} placeholder="-" />
        </div>
        <div className="winols-prop-row">
          <label>Ед.измер. / Id:</label>
          <div className="winols-inline-pair">
            <input
              className="input-ctrl"
              list="winols-units-list"
              value={aUnit}
              onChange={(e) => setAUnit(e.target.value)}
              style={{ flex: 1 }}
            />
            <span className="winols-sub-lbl">Id:</span>
            <input
              className="input-ctrl mono"
              value={aSigId}
              onChange={(e) => setASigId(e.target.value)}
              style={{ flex: 1 }}
              placeholder="ID"
            />
          </div>
        </div>
        <div className="winols-prop-row">
          <label>Источник данных:</label>
          <select
            className="select-ctrl"
            value={aSource}
            onChange={(e) => setASource(e.target.value as AxisSource)}
          >
            <option value="index">Индексы 0..N (Авто)</option>
            <option value="address">EPROM / Из прошивки (HEX-адрес)</option>
            <option value="fixed">Фиксированные значения (вручную)</option>
          </select>
        </div>

        {aSource === 'address' && (
          <>
            <div className="winols-prop-row">
              <label>Начальный адрес:</label>
              <div className="winols-addr-group">
                <input
                  className="input-ctrl mono"
                  value={aAddr}
                  onChange={(e) => setAAddr(e.target.value)}
                  placeholder="18EBF0"
                />
                <button
                  type="button"
                  className="btn-mini"
                  onClick={() => stepAddress(aAddr, -elemSizeFromOrg(aOrg), setAAddr)}
                  title="Сдвинуть назад"
                >
                  &lt;
                </button>
                <button
                  type="button"
                  className="btn-mini"
                  onClick={() => stepAddress(aAddr, elemSizeFromOrg(aOrg), setAAddr)}
                  title="Сдвинуть вперёд"
                >
                  &gt;
                </button>
                <button
                  type="button"
                  className="btn-mini"
                  disabled={cursorAddress === undefined}
                  onClick={() => {
                    if (cursorAddress !== undefined) {
                      setAAddr(cursorAddress.toString(16).toUpperCase());
                    }
                  }}
                >
                  От курсора в hex-дампе
                </button>
              </div>
            </div>
            <div className="winols-prop-row">
              <label>Data organization:</label>
              <div className="winols-inline-pair">
                <select
                  className="select-ctrl"
                  style={{ flex: 1 }}
                  value={aOrg}
                  onChange={(e) => setAOrg(e.target.value as WinOlsDataOrg)}
                >
                  <option value="8bit">8 Бит</option>
                  <option value="16lohi">16 Бит (LoHi)</option>
                  <option value="16hilo">16 Бит (HiLo)</option>
                  <option value="32lohi">32 Бит (LoHi)</option>
                  <option value="32hilo">32 Бит (HiLo)</option>
                  <option value="f32lohi">32 Бит Float (LoHi)</option>
                  <option value="f32hilo">32 Бит Float (HiLo)</option>
                </select>
                <label className="winols-chk">
                  <input
                    type="checkbox"
                    checked={aSigned}
                    onChange={(e) => setASigned(e.target.checked)}
                  />
                  <span>Знак</span>
                </label>
              </div>
            </div>
          </>
        )}

        {aSource === 'fixed' && (
          <div className="winols-prop-row">
            <label>Значения (через запятую):</label>
            <input
              className="input-ctrl mono"
              value={aFixed}
              onChange={(e) => setAFixed(e.target.value)}
              placeholder="800, 1000, 1500, 2000, 2500, 3000, 4000"
            />
          </div>
        )}

        <div className="winols-formula-box">
          <div className="winols-formula-flags">
            <label className="winols-chk">
              <input type="checkbox" checked={aRecip} onChange={(e) => setARecip(e.target.checked)} />
              <span>Обратный (1/x)</span>
            </label>
            <label className="winols-chk">
              <input type="checkbox" checked={aRev} onChange={(e) => setARev(e.target.checked)} />
              <span>Обратный порядок (Зеркало)</span>
            </label>
          </div>
          <div className="winols-fraction">
            <span>Значение *</span>
            <div className="winols-frac-stack">
              <input
                className="input-ctrl mono"
                value={aFactor}
                onChange={(e) => setAFactor(e.target.value)}
                title="Множитель"
              />
              <div className="winols-frac-bar" />
              <input
                className="input-ctrl mono"
                value={aDenom}
                onChange={(e) => setADenom(e.target.value)}
                title="Делитель"
              />
            </div>
            <span>+</span>
            <input
              className="input-ctrl mono"
              style={{ width: 78 }}
              value={aOffset}
              onChange={(e) => setAOffset(e.target.value)}
              title="Смещение"
            />
          </div>
        </div>

        <div className="winols-prop-row">
          <label>Точность и пресеты:</label>
          <div className="winols-inline-pair">
            <input
              type="number"
              min={0}
              max={6}
              className="input-ctrl mono"
              style={{ width: 64 }}
              value={aPrec}
              onChange={(e) => setAPrec(e.target.value)}
            />
            <div className="winols-preset-pad">
              <button type="button" className="btn-mini" onClick={() => { setAFactor('1'); setADenom('1'); setAOffset('0'); setAUnit('rpm'); setAPrec('0'); }}>rpm</button>
              <button type="button" className="btn-mini" onClick={() => { setAFactor('0.01'); setADenom('1'); setAOffset('0'); setAUnit('mg/str'); setAPrec('1'); }}>mg</button>
              <button type="button" className="btn-mini" onClick={() => { setAFactor('0.1'); setADenom('1'); setAOffset('-273.1'); setAUnit('°C'); setAPrec('1'); }}>°C</button>
              <button type="button" className="btn-mini" onClick={() => { setAFactor('0.01'); setADenom('1'); setAOffset('0'); setAUnit('%'); setAPrec('1'); }}>%</button>
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="modal-backdrop winols-props-backdrop" onClick={onClose}>
      <div
        className="modal-card winols-props-window"
        style={{ transform: `translate(${dragPos.x}px, ${dragPos.y}px)` }}
        onClick={(e) => e.stopPropagation()}
      >
        <datalist id="winols-names-list">
          {QUICK_MAP_NAMES.map((n) => (
            <option key={n} value={n} />
          ))}
        </datalist>
        <datalist id="winols-units-list">
          {QUICK_UNITS.map((u) => (
            <option key={u} value={u} />
          ))}
        </datalist>

        <div
          className="winols-props-titlebar"
          onMouseDown={onTitleMouseDown}
          title="Перетащите окно в сторону, чтобы видеть карту на фоне"
        >
          <span>Свойство для... — {name || 'Карта'}</span>
          <button type="button" className="winols-close-x" onClick={onClose} title="Закрыть (Esc)">
            ✕
          </button>
        </div>

        <div className="winols-props-tabs" role="tablist">
          {(
            [
              ['map', 'Карта'],
              ['xaxis', 'X-Ось'],
              ['yaxis', 'Y-Ось'],
              ['comment', 'Комментарий'],
              ['tools', 'Tools'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={activeTab === id}
              className={`winols-tab-btn ${activeTab === id ? 'active' : ''}`}
              onClick={() => setActiveTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        {errorMsg && <div className="error-banner" style={{ margin: '8px 12px 0' }}>{errorMsg}</div>}
        {infoMsg && <div className="ok-banner" style={{ margin: '8px 12px 0' }}>{infoMsg}</div>}

        <form onSubmit={handleSave} className="winols-props-body">
          {activeTab === 'map' && (
            <div className="winols-prop-grid">
              <div className="winols-prop-row">
                <label>Имя:</label>
                <div className="winols-inline-pair">
                  <input
                    className="input-ctrl"
                    list="winols-names-list"
                    style={{ flex: 1 }}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                  />
                </div>
              </div>

              <div className="winols-prop-row">
                <label>Описание:</label>
                <input
                  className="input-ctrl"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>

              <div className="winols-prop-row">
                <label>Ед.измер.:</label>
                <div className="winols-inline-pair">
                  <input
                    className="input-ctrl"
                    list="winols-units-list"
                    style={{ flex: 1 }}
                    value={unit}
                    onChange={(e) => setUnit(e.target.value)}
                  />
                  <span className="winols-sub-lbl">Id:</span>
                  <input
                    className="input-ctrl mono"
                    style={{ flex: 1 }}
                    value={signatureId}
                    onChange={(e) => setSignatureId(e.target.value)}
                    placeholder="Signature ID"
                  />
                </div>
              </div>

              <div className="winols-prop-row">
                <label>Skip bytes per line:</label>
                <input
                  type="number"
                  min={0}
                  max={4096}
                  className="input-ctrl mono"
                  style={{ width: 110 }}
                  value={skipBytesPerLine}
                  onChange={(e) => setSkipBytesPerLine(e.target.value)}
                />
              </div>

              <div className="winols-prop-row">
                <label>Начальный адрес:</label>
                <div className="winols-addr-group">
                  <input
                    className="input-ctrl mono"
                    value={addrHex}
                    onChange={(e) => setAddrHex(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn-mini"
                    onClick={() => stepAddress(addrHex, -elemSizeFromOrg(dataOrg), setAddrHex)}
                    title="Уменьшить адрес на размер элемента"
                  >
                    &lt;
                  </button>
                  <button
                    type="button"
                    className="btn-mini"
                    onClick={() => stepAddress(addrHex, elemSizeFromOrg(dataOrg), setAddrHex)}
                    title="Увеличить адрес на размер элемента"
                  >
                    &gt;
                  </button>
                  <button
                    type="button"
                    className="btn-mini"
                    disabled={cursorAddress === undefined}
                    onClick={() => {
                      if (cursorAddress !== undefined) {
                        setAddrHex(cursorAddress.toString(16).toUpperCase());
                      }
                    }}
                    title={
                      cursorAddress !== undefined
                        ? `Подставить 0x${cursorAddress.toString(16).toUpperCase()}`
                        : 'Нет активного курсора в hex-дампе'
                    }
                  >
                    От курсора в hex-дампе
                  </button>
                </div>
              </div>

              <div className="winols-prop-row">
                <label>Тип:</label>
                <select
                  className="select-ctrl"
                  value={mapType}
                  onChange={(e) => {
                    const v = e.target.value as '1' | '2' | '3';
                    setMapType(v);
                    if (v === '1') {
                      setCols('1');
                      setRows('1');
                    } else if (v === '2' && parseInt(rows, 10) > 1 && parseInt(cols, 10) > 1) {
                      setRows('1');
                    }
                  }}
                >
                  <option value="1">Одномерная (1D / Константа)</option>
                  <option value="2">Двумерная (2D / Кривая)</option>
                  <option value="3">Многомерная (3D / Карта)</option>
                </select>
              </div>

              <div className="winols-prop-row">
                <label>Столбец x строки:</label>
                <div className="winols-inline-pair">
                  <input
                    type="number"
                    min={1}
                    max={1024}
                    className="input-ctrl mono"
                    style={{ width: 96 }}
                    value={cols}
                    onChange={(e) => setCols(e.target.value)}
                  />
                  <span className="winols-sub-lbl">x</span>
                  <input
                    type="number"
                    min={1}
                    max={1024}
                    className="input-ctrl mono"
                    style={{ width: 96 }}
                    value={rows}
                    onChange={(e) => setRows(e.target.value)}
                  />
                </div>
              </div>

              <div className="winols-prop-row">
                <label>Data organization:</label>
                <div className="winols-inline-pair">
                  <select
                    className="select-ctrl"
                    style={{ flex: 1 }}
                    value={dataOrg}
                    onChange={(e) => setDataOrg(e.target.value as WinOlsDataOrg)}
                  >
                    <option value="8bit">8 Бит</option>
                    <option value="16lohi">16 Бит (LoHi)</option>
                    <option value="16hilo">16 Бит (HiLo)</option>
                    <option value="32lohi">32 Бит (LoHi)</option>
                    <option value="32hilo">32 Бит (HiLo)</option>
                    <option value="f32lohi">32 Бит Float (LoHi)</option>
                    <option value="f32hilo">32 Бит Float (HiLo)</option>
                  </select>
                  <span className="winols-sub-lbl">Пропустить:</span>
                  <input
                    type="number"
                    min={0}
                    max={64}
                    className="input-ctrl mono"
                    style={{ width: 64 }}
                    value={skipBytes}
                    onChange={(e) => setSkipBytes(e.target.value)}
                  />
                </div>
              </div>

              <div className="winols-prop-row">
                <label>Числовой формат:</label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
                  <select
                    className="select-ctrl"
                    value={numberFormat}
                    onChange={(e) => setNumberFormat(e.target.value as 'decimal' | 'hex' | 'binary')}
                  >
                    <option value="decimal">Десят. (Base 10 System)</option>
                    <option value="hex">Шестнадц. (Base 16 System)</option>
                    <option value="binary">Бинарный (Base 2 Системы)</option>
                  </select>
                  <div className="winols-chk-grid">
                    <label className="winols-chk">
                      <input
                        type="checkbox"
                        checked={signedFlag}
                        onChange={(e) => setSignedFlag(e.target.checked)}
                      />
                      <span>Знак</span>
                    </label>
                    <label className="winols-chk">
                      <input
                        type="checkbox"
                        checked={showDiff}
                        onChange={(e) => setShowDiff(e.target.checked)}
                      />
                      <span>Разность</span>
                    </label>
                    <label className="winols-chk">
                      <input
                        type="checkbox"
                        checked={showOrig}
                        onChange={(e) => setShowOrig(e.target.checked)}
                      />
                      <span>Оригинальные значен.</span>
                    </label>
                    <label className="winols-chk">
                      <input
                        type="checkbox"
                        checked={showPercent}
                        onChange={(e) => setShowPercent(e.target.checked)}
                      />
                      <span>Проценты (%)</span>
                    </label>
                  </div>
                </div>
              </div>

              <div className="winols-prop-row">
                <label>Правая сторона:</label>
                <select
                  className="select-ctrl"
                  value={rightPanel}
                  onChange={(e) => setRightPanel(e.target.value as 'bars' | 'none')}
                >
                  <option value="bars">Диаграммы</option>
                  <option value="none">Скрыть</option>
                </select>
              </div>

              <div className="winols-prop-row">
                <label>Диапазон:</label>
                <div className="winols-inline-pair">
                  <input
                    className="input-ctrl mono"
                    style={{ width: 92 }}
                    value={minPhys}
                    onChange={(e) => setMinPhys(e.target.value)}
                    placeholder="0"
                  />
                  <span className="winols-sub-lbl">..</span>
                  <input
                    className="input-ctrl mono"
                    style={{ width: 98 }}
                    value={maxPhys}
                    onChange={(e) => setMaxPhys(e.target.value)}
                    placeholder="65535"
                  />
                  <button type="button" className="btn-mini" onClick={handleAutoRange}>
                    Авто
                  </button>
                </div>
              </div>

              <div className="winols-formula-box">
                <div className="winols-formula-flags">
                  <label className="winols-chk">
                    <input
                      type="checkbox"
                      checked={useFactorOffset}
                      onChange={(e) => setUseFactorOffset(e.target.checked)}
                    />
                    <span>Множитель, отклон.</span>
                  </label>
                  <label className="winols-chk">
                    <input
                      type="checkbox"
                      checked={reciprocal}
                      disabled={!useFactorOffset}
                      onChange={(e) => setReciprocal(e.target.checked)}
                    />
                    <span>Обратный</span>
                  </label>
                </div>
                <div className="winols-fraction">
                  <span>Значение *</span>
                  <div className="winols-frac-stack">
                    <input
                      className="input-ctrl mono"
                      disabled={!useFactorOffset}
                      value={factor}
                      onChange={(e) => setFactor(e.target.value)}
                      title="Множитель (числитель)"
                    />
                    <div className="winols-frac-bar" />
                    <input
                      className="input-ctrl mono"
                      disabled={!useFactorOffset}
                      value={denominator}
                      onChange={(e) => setDenominator(e.target.value)}
                      title="Делитель (знаменатель)"
                    />
                  </div>
                  <span>+</span>
                  <input
                    className="input-ctrl mono"
                    style={{ width: 78 }}
                    disabled={!useFactorOffset}
                    value={offset}
                    onChange={(e) => setOffset(e.target.value)}
                    title="Смещение (Offset)"
                  />
                </div>
              </div>

              <div className="winols-prop-row">
                <label>Точность / Пресеты:</label>
                <div className="winols-inline-pair" style={{ justifyContent: 'space-between' }}>
                  <input
                    type="number"
                    min={0}
                    max={6}
                    className="input-ctrl mono"
                    style={{ width: 64 }}
                    value={precision}
                    onChange={(e) => setPrecision(e.target.value)}
                    title="Знаков после запятой"
                  />
                  <div className="winols-preset-pad">
                    <button type="button" className="btn-mini" onClick={() => applyQuickPreset('bar')}>Bar</button>
                    <button type="button" className="btn-mini" onClick={() => applyQuickPreset('degC')}>°C</button>
                    <button type="button" className="btn-mini" onClick={() => applyQuickPreset('one')}>1</button>
                    <button type="button" className="btn-mini" onClick={() => applyQuickPreset('pct')}>%</button>
                    <button type="button" className="btn-mini" onClick={() => applyQuickPreset('fx')}>f(x)</button>
                    <button type="button" className="btn-mini" onClick={() => applyQuickPreset('rpm')}>rpm</button>
                  </div>
                </div>
              </div>

              <div className="winols-prop-row">
                <label style={{ color: '#60a5fa' }}>Offset map:</label>
                <select
                  className="select-ctrl"
                  value={offsetMapId}
                  onChange={(e) => setOffsetMapId(e.target.value)}
                >
                  <option value="">(нет)</option>
                  {allMaps
                    .filter((m) => m.id !== mapDef.id)
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} (0x{m.address.toString(16).toUpperCase()})
                      </option>
                    ))}
                </select>
              </div>
            </div>
          )}

          {activeTab === 'xaxis' && renderAxisTab('X')}
          {activeTab === 'yaxis' && renderAxisTab('Y')}

          {activeTab === 'comment' && (
            <div className="winols-prop-grid">
              <div className="winols-prop-row">
                <label>Папка / Категория:</label>
                <input
                  className="input-ctrl"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                />
              </div>
              <div className="winols-prop-row" style={{ alignItems: 'flex-start' }}>
                <label>Комментарий:</label>
                <textarea
                  className="input-ctrl"
                  rows={7}
                  style={{ width: '100%', resize: 'vertical', fontFamily: 'inherit' }}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="Заметки калибровщика по карте, режимам работы ЭБУ, предельным значениям..."
                />
              </div>
              <div className="winols-prop-row">
                <label>Дубликаты Codeblock:</label>
                <input
                  className="input-ctrl mono"
                  value={dupsText}
                  onChange={(e) => setDupsText(e.target.value)}
                  placeholder="0x71000, 0x79000"
                />
              </div>
              <div className="winols-prop-row">
                <label>Источник (Data source):</label>
                <input
                  className="input-ctrl"
                  value={dataSource}
                  onChange={(e) => setDataSource(e.target.value)}
                  placeholder="EPROM"
                />
              </div>
            </div>
          )}

          {activeTab === 'tools' && (
            <div className="winols-prop-grid">
              <div className="winols-prop-row">
                <label>Порядок обхода:</label>
                <select
                  className="select-ctrl"
                  value={layout}
                  onChange={(e) => setLayout(e.target.value as MatrixLayout)}
                >
                  <option value="row_major">Row-Major (по строкам — Bosch / Siemens)</option>
                  <option value="col_major">Col-Major (по столбцам — Denso / Motorola)</option>
                </select>
              </div>
              <div className="winols-tools-actions">
                <button type="button" className="btn-secondary" onClick={handleSwapAxes}>
                  ⇄ Поменять оси X и Y местами
                </button>
                <button type="button" className="btn-secondary" onClick={handleCopyProps}>
                  📋 Копировать свойства карты (Ctrl+Alt+C)
                </button>
                <button type="button" className="btn-secondary" onClick={handlePasteProps}>
                  📥 Вставить свойства карты
                </button>
                <button
                  type="button"
                  className="btn-danger"
                  disabled={busy}
                  onClick={handleDelete}
                >
                  🗑 Удалить карту из проекта
                </button>
              </div>
            </div>
          )}

          {showHelp && (
            <div className="winols-help-box">
              <strong>Горячие клавиши WinOLS:</strong> <code>Alt+Enter</code> — открыть свойства карты;{' '}
              <code>ПКМ по таблице → Свойства...</code> — контекстное меню; перетащите заголовок окна,
              чтобы сдвинуть его в сторону и нажать <strong>Применить</strong> для живого предпросмотра.
            </div>
          )}

          <div className="winols-props-footer">
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => void persistMap(false)}
            >
              Применить
            </button>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="submit" className="btn-primary" disabled={busy}>
                OK
              </button>
              <button type="button" className="btn-secondary" onClick={onClose}>
                Отмена
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setShowHelp((v) => !v)}
              >
                Справка
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};

