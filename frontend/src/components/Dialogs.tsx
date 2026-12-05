import React, { useRef, useState } from 'react';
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
 * 1. Импорт и экспорт баз описаний (.A2L / Damos .DAM / TunerPro .XDF / .JSON)
 * ============================================================================ */
interface DefinitionsModalProps {
  projectId: string;
  samplesDir?: string;
  onImported: (maps: MapDefinition[]) => void;
  onClose: () => void;
}

export const DefinitionsModal: React.FC<DefinitionsModalProps> = ({
  projectId,
  samplesDir,
  onImported,
  onClose,
}) => {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [offsetText, setOffsetText] = useState<string>('0x0');
  const [replaceExisting, setReplaceExisting] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      setErrorMsg('Выберите файл описания (.a2l, .dam, .xdf или .json).');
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
      const maps = await api.importDefinitions(projectId, selectedFile, parsedOffset, replaceExisting);
      onImported(maps);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header-row">
          <h3>Базы описаний калибровок: ASAM A2L • Damos • TunerPro XDF • MapPack</h3>
          <button className="btn-secondary" onClick={onClose}>
            ✕ Закрыть
          </button>
        </div>

        <p className="muted-note">
          Поддерживается импорт промышленных файлов <code>.A2L</code> (включая <code>RAT_FUNC</code>,{' '}
          <code>LINEAR</code>, <code>COM_AXIS / STD_AXIS / FIX_AXIS</code>), классических{' '}
          <code>Damos (.DAM)</code>, <code>TunerPro (.XDF)</code> и <code>MapPack (.JSON)</code>. При
          адаптации дамоса от соседнего софта укажите смещение <code>±Address Offset</code>.
        </p>

        {samplesDir && (
          <div className="info-callout">
            Готовые тестовые файлы лежат в каталоге: <code>{samplesDir}</code> (а также в папке{' '}
            <code>samples/</code> корня проекта).
          </div>
        )}

        {errorMsg && <div className="error-banner">{errorMsg}</div>}

        <form onSubmit={handleImport} className="modal-section-box">
          <h4>Импорт описаний карт в проект</h4>
          <input
            ref={fileRef}
            type="file"
            accept=".a2l,.dam,.damos,.dcm,.txt,.xdf,.xml,.json"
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
              Выбрать файл (.A2L / .DAM / .XDF / INCA .DCM / .JSON)...
            </button>
            <span className="mono-badge">
              {selectedFile ? `${selectedFile.name} (${(selectedFile.size / 1024).toFixed(1)} KB)` : 'Файл не выбран'}
            </span>
          </div>

          <div className="form-grid" style={{ marginTop: 10 }}>
            <label className="form-field">
              <span>Сдвиг адресов (±Offset, HEX или DEC):</span>
              <input
                className="input-ctrl mono"
                value={offsetText}
                onChange={(e) => setOffsetText(e.target.value)}
                placeholder="0x0, +0x1000, -0x800"
              />
            </label>

            <label className="form-field" style={{ justifyContent: 'flex-end' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', paddingBottom: 6 }}>
                <input
                  type="checkbox"
                  checked={replaceExisting}
                  onChange={(e) => setReplaceExisting(e.target.checked)}
                />
                Заменить текущие карты проекта (иначе — добавить новые)
              </span>
            </label>
          </div>

          <div className="modal-actions">
            <button type="submit" className="btn-primary" disabled={busy || !selectedFile}>
              {busy ? 'Импорт и разбор...' : 'Импортировать карты'}
            </button>
          </div>
        </form>

        <div className="modal-section-box">
          <h4>Экспорт текущего дерева карт (MapPack)</h4>
          <p className="muted-note" style={{ marginBottom: 10 }}>
            Выгрузите найденные сканером или созданные вручную карты для повторного использования в
            TunerPro или других проектах OpenOLS Studio.
          </p>
          <div className="toolbar-group">
            <a
              className="btn btn-secondary"
              href={api.getExportDefsUrl(projectId, 'xdf')}
              download
            >
              ⬇ Экспорт в TunerPro (.XDF)
            </a>
            <a
              className="btn btn-secondary"
              href={api.getExportDefsUrl(projectId, 'json')}
              download
            >
              ⬇ Экспорт в OpenOLS MapPack (.JSON)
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
 * 3. Редактор параметров и осей калибровочной карты (Свойства карты)
 * ============================================================================ */
interface MapPropertiesModalProps {
  projectId: string;
  mapDef: MapDefinition;
  onSaved: (updated: MapDefinition) => void;
  onDeleted: (mapId: string) => void;
  onClose: () => void;
}

export const MapPropertiesModal: React.FC<MapPropertiesModalProps> = ({
  projectId,
  mapDef,
  onSaved,
  onDeleted,
  onClose,
}) => {
  const [name, setName] = useState(mapDef.name);
  const [category, setCategory] = useState(mapDef.category);
  const [description, setDescription] = useState(mapDef.description);
  const [unit, setUnit] = useState(mapDef.unit);
  const [addrHex, setAddrHex] = useState(`0x${mapDef.address.toString(16).toUpperCase()}`);
  const [cols, setCols] = useState(String(mapDef.cols));
  const [rows, setRows] = useState(String(mapDef.rows));
  const [dataType, setDataType] = useState<DataType>(mapDef.data_type);
  const [byteOrder, setByteOrder] = useState<ByteOrder>(mapDef.byte_order);
  const [layout, setLayout] = useState<MatrixLayout>(mapDef.layout);

  const [factor, setFactor] = useState(String(mapDef.formula.factor));
  const [offset, setOffset] = useState(String(mapDef.formula.offset));
  const [precision, setPrecision] = useState(String(mapDef.formula.precision));

  const [xName, setXName] = useState(mapDef.x_axis.name);
  const [xUnit, setXUnit] = useState(mapDef.x_axis.unit);
  const [xSource, setXSource] = useState<AxisSource>(mapDef.x_axis.source);
  const [xAddrHex, setXAddrHex] = useState(
    mapDef.x_axis.address !== null ? `0x${mapDef.x_axis.address.toString(16).toUpperCase()}` : ''
  );
  const [xFactor, setXFactor] = useState(String(mapDef.x_axis.formula.factor));
  const [xOffset, setXOffset] = useState(String(mapDef.x_axis.formula.offset));

  const [yName, setYName] = useState(mapDef.y_axis.name);
  const [yUnit, setYUnit] = useState(mapDef.y_axis.unit);
  const [ySource, setYSource] = useState<AxisSource>(mapDef.y_axis.source);
  const [yAddrHex, setYAddrHex] = useState(
    mapDef.y_axis.address !== null ? `0x${mapDef.y_axis.address.toString(16).toUpperCase()}` : ''
  );
  const [yFactor, setYFactor] = useState(String(mapDef.y_axis.formula.factor));
  const [yOffset, setYOffset] = useState(String(mapDef.y_axis.formula.offset));

  const [dupsText, setDupsText] = useState(
    mapDef.duplicate_addresses.map((a) => `0x${a.toString(16).toUpperCase()}`).join(', ')
  );

  const [signatureId, setSignatureId] = useState(mapDef.signature_id || '');
  const [dataSource, setDataSource] = useState(mapDef.data_source || '');
  const [skipBytes, setSkipBytes] = useState(String(mapDef.skip_bytes || 0));
  const [numberFormat, setNumberFormat] = useState<'decimal' | 'hex' | 'signed'>(
    mapDef.number_format || 'decimal'
  );
  const [epsonFactor, setEpsonFactor] = useState(String(mapDef.epson_factor || 0));
  const [statAddrHex, setStatAddrHex] = useState(
    mapDef.stat_address !== null ? `0x${mapDef.stat_address.toString(16).toUpperCase()}` : ''
  );

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedAddr = parseHexAddr(addrHex);
    const nCols = Math.max(1, parseInt(cols, 10) || 1);
    const nRows = Math.max(1, parseInt(rows, 10) || 1);
    if (Number.isNaN(parsedAddr) || parsedAddr < 0) {
      setErrorMsg('Укажите корректный HEX-адрес начала данных карты.');
      return;
    }

    const parsedXAddr = xSource === 'address' ? parseHexAddr(xAddrHex) : null;
    const parsedYAddr = ySource === 'address' ? parseHexAddr(yAddrHex) : null;
    if (xSource === 'address' && (parsedXAddr === null || Number.isNaN(parsedXAddr))) {
      setErrorMsg('Укажите корректный HEX-адрес оси X или переключите источник оси.');
      return;
    }
    if (ySource === 'address' && (parsedYAddr === null || Number.isNaN(parsedYAddr))) {
      setErrorMsg('Укажите корректный HEX-адрес оси Y или переключите источник оси.');
      return;
    }

    const dupAddrs = dupsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map(parseHexAddr)
      .filter((n) => !Number.isNaN(n) && n >= 0);

    const parsedStat = statAddrHex.trim() ? parseHexAddr(statAddrHex) : null;

    const dims: 1 | 2 | 3 = nRows === 1 && nCols === 1 ? 1 : nRows === 1 ? 2 : 3;

    const updated: MapDefinition = {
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
      data_type: dataType,
      byte_order: byteOrder,
      signature_id: signatureId.trim(),
      data_source: dataSource.trim(),
      skip_bytes: Math.max(0, parseInt(skipBytes, 10) || 0),
      number_format: numberFormat,
      epson_factor: parseFloat(epsonFactor.replace(',', '.')) || 0,
      stat_address: parsedStat,
      formula: {
        ...mapDef.formula,
        is_rational: false,
        factor: parseFloat(factor.replace(',', '.')) || 1.0,
        offset: parseFloat(offset.replace(',', '.')) || 0.0,
        precision: Math.max(0, Math.min(6, parseInt(precision, 10) || 0)),
      },
      x_axis: {
        ...mapDef.x_axis,
        name: xName.trim() || 'Axis X',
        unit: xUnit.trim(),
        length: nCols,
        source: xSource,
        address: parsedXAddr,
        formula: {
          ...mapDef.x_axis.formula,
          is_rational: false,
          factor: parseFloat(xFactor.replace(',', '.')) || 1.0,
          offset: parseFloat(xOffset.replace(',', '.')) || 0.0,
        },
      },
      y_axis: {
        ...mapDef.y_axis,
        name: yName.trim() || 'Axis Y',
        unit: yUnit.trim(),
        length: nRows,
        source: ySource,
        address: parsedYAddr,
        formula: {
          ...mapDef.y_axis.formula,
          is_rational: false,
          factor: parseFloat(yFactor.replace(',', '.')) || 1.0,
          offset: parseFloat(yOffset.replace(',', '.')) || 0.0,
        },
      },
      duplicate_addresses: dupAddrs,
    };

    setBusy(true);
    setErrorMsg('');
    try {
      const res = await api.updateMapDef(projectId, mapDef.id, updated);
      onSaved(res);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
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

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header-row">
          <h3>Свойства и структура калибровочной карты</h3>
          <button className="btn-secondary" onClick={onClose}>
            ✕ Закрыть
          </button>
        </div>

        {errorMsg && <div className="error-banner">{errorMsg}</div>}

        <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="form-grid">
            <label className="form-field">
              <span>Название карты:</span>
              <input className="input-ctrl" value={name} onChange={(e) => setName(e.target.value)} required />
            </label>
            <label className="form-field">
              <span>Папка / Категория:</span>
              <input className="input-ctrl" value={category} onChange={(e) => setCategory(e.target.value)} />
            </label>
            <label className="form-field">
              <span>HEX-адрес данных:</span>
              <input className="input-ctrl mono" value={addrHex} onChange={(e) => setAddrHex(e.target.value)} />
            </label>
            <label className="form-field">
              <span>Единица измерения Z:</span>
              <input className="input-ctrl" value={unit} onChange={(e) => setUnit(e.target.value)} />
            </label>
            <label className="form-field">
              <span>Столбцов (Cols / X):</span>
              <input type="number" min={1} max={128} className="input-ctrl" value={cols} onChange={(e) => setCols(e.target.value)} />
            </label>
            <label className="form-field">
              <span>Строк (Rows / Y):</span>
              <input type="number" min={1} max={128} className="input-ctrl" value={rows} onChange={(e) => setRows(e.target.value)} />
            </label>
            <label className="form-field">
              <span>Тип данных:</span>
              <select className="select-ctrl" value={dataType} onChange={(e) => setDataType(e.target.value as DataType)}>
                <option value="u8">8-bit Unsigned (u8)</option>
                <option value="i8">8-bit Signed (i8)</option>
                <option value="u16">16-bit Unsigned (u16)</option>
                <option value="i16">16-bit Signed (i16)</option>
                <option value="u32">32-bit Unsigned (u32)</option>
                <option value="i32">32-bit Signed (i32)</option>
                <option value="f32">32-bit Float (f32)</option>
              </select>
            </label>
            <label className="form-field">
              <span>Порядок байт и обход:</span>
              <div style={{ display: 'flex', gap: 6 }}>
                <select className="select-ctrl" style={{ flex: 1 }} value={byteOrder} onChange={(e) => setByteOrder(e.target.value as ByteOrder)}>
                  <option value="lohi">LoHi (LE)</option>
                  <option value="hilo">HiLo (BE)</option>
                </select>
                <select className="select-ctrl" style={{ flex: 1 }} value={layout} onChange={(e) => setLayout(e.target.value as MatrixLayout)}>
                  <option value="row_major">Row-Major</option>
                  <option value="col_major">Col-Major</option>
                </select>
              </div>
            </label>
            <label className="form-field">
              <span>Множитель Z (Factor):</span>
              <input className="input-ctrl mono" value={factor} onChange={(e) => setFactor(e.target.value)} />
            </label>
            <label className="form-field">
              <span>Смещение Z (Offset) и Знаков:</span>
              <div style={{ display: 'flex', gap: 6 }}>
                <input className="input-ctrl mono" style={{ flex: 1 }} value={offset} onChange={(e) => setOffset(e.target.value)} />
                <input type="number" min={0} max={6} className="input-ctrl mono" style={{ width: 64 }} value={precision} onChange={(e) => setPrecision(e.target.value)} title="Знаков после запятой" />
              </div>
            </label>
          </div>

          <div className="form-grid">
            <div className="modal-section-box">
              <h4>Ось X (Столбцы)</h4>
              <div className="form-grid">
                <label className="form-field">
                  <span>Имя:</span>
                  <input className="input-ctrl" value={xName} onChange={(e) => setXName(e.target.value)} />
                </label>
                <label className="form-field">
                  <span>Ед. изм.:</span>
                  <input className="input-ctrl" value={xUnit} onChange={(e) => setXUnit(e.target.value)} />
                </label>
                <label className="form-field">
                  <span>Источник:</span>
                  <select className="select-ctrl" value={xSource} onChange={(e) => setXSource(e.target.value as AxisSource)}>
                    <option value="index">Индексы 0..N</option>
                    <option value="fixed">Фиксированный массив</option>
                    <option value="address">Из прошивки (HEX)</option>
                  </select>
                </label>
                <label className="form-field">
                  <span>Адрес оси X:</span>
                  <input className="input-ctrl mono" value={xAddrHex} onChange={(e) => setXAddrHex(e.target.value)} disabled={xSource !== 'address'} placeholder="0x..." />
                </label>
                <label className="form-field">
                  <span>Factor X:</span>
                  <input className="input-ctrl mono" value={xFactor} onChange={(e) => setXFactor(e.target.value)} />
                </label>
                <label className="form-field">
                  <span>Offset X:</span>
                  <input className="input-ctrl mono" value={xOffset} onChange={(e) => setXOffset(e.target.value)} />
                </label>
              </div>
            </div>

            <div className="modal-section-box">
              <h4>Ось Y (Строки)</h4>
              <div className="form-grid">
                <label className="form-field">
                  <span>Имя:</span>
                  <input className="input-ctrl" value={yName} onChange={(e) => setYName(e.target.value)} />
                </label>
                <label className="form-field">
                  <span>Ед. изм.:</span>
                  <input className="input-ctrl" value={yUnit} onChange={(e) => setYUnit(e.target.value)} />
                </label>
                <label className="form-field">
                  <span>Источник:</span>
                  <select className="select-ctrl" value={ySource} onChange={(e) => setYSource(e.target.value as AxisSource)}>
                    <option value="index">Индексы 0..N</option>
                    <option value="fixed">Фиксированный массив</option>
                    <option value="address">Из прошивки (HEX)</option>
                  </select>
                </label>
                <label className="form-field">
                  <span>Адрес оси Y:</span>
                  <input className="input-ctrl mono" value={yAddrHex} onChange={(e) => setYAddrHex(e.target.value)} disabled={ySource !== 'address'} placeholder="0x..." />
                </label>
                <label className="form-field">
                  <span>Factor Y:</span>
                  <input className="input-ctrl mono" value={yFactor} onChange={(e) => setYFactor(e.target.value)} />
                </label>
                <label className="form-field">
                  <span>Offset Y:</span>
                  <input className="input-ctrl mono" value={yOffset} onChange={(e) => setYOffset(e.target.value)} />
                </label>
              </div>
            </div>
          </div>

          <div className="form-grid">
            <label className="form-field">
              <span>Адреса дубликатов Codeblock (через запятую):</span>
              <input className="input-ctrl mono" value={dupsText} onChange={(e) => setDupsText(e.target.value)} placeholder="0x71000, 0x79000" />
            </label>
            <label className="form-field">
              <span>Описание / инженерная заметка:</span>
              <input className="input-ctrl" value={description} onChange={(e) => setDescription(e.target.value)} />
            </label>
          </div>

          <div className="modal-section-box">
            <h4>WinOLS properties (Signature / Data source / Format)</h4>
            <div className="form-grid">
              <label className="form-field">
                <span>Signature ID:</span>
                <input className="input-ctrl mono" value={signatureId} onChange={(e) => setSignatureId(e.target.value)} placeholder="CD46" />
              </label>
              <label className="form-field">
                <span>Data source:</span>
                <input className="input-ctrl" value={dataSource} onChange={(e) => setDataSource(e.target.value)} placeholder="Epson" />
              </label>
              <label className="form-field">
                <span>Number format:</span>
                <select className="select-ctrl" value={numberFormat} onChange={(e) => setNumberFormat(e.target.value as 'decimal' | 'hex' | 'signed')}>
                  <option value="decimal">Decimal (Base 10)</option>
                  <option value="hex">Hexadecimal</option>
                  <option value="signed">Signed</option>
                </select>
              </label>
              <label className="form-field">
                <span>Skip bytes:</span>
                <input className="input-ctrl mono" value={skipBytes} onChange={(e) => setSkipBytes(e.target.value)} />
              </label>
              <label className="form-field">
                <span>Epson factor:</span>
                <input className="input-ctrl mono" value={epsonFactor} onChange={(e) => setEpsonFactor(e.target.value)} />
              </label>
              <label className="form-field">
                <span>Stat address (HEX):</span>
                <input className="input-ctrl mono" value={statAddrHex} onChange={(e) => setStatAddrHex(e.target.value)} placeholder="0x..." />
              </label>
            </div>
          </div>

          <div className="modal-actions" style={{ justifyContent: 'space-between' }}>
            <button type="button" className="btn btn-danger" disabled={busy} onClick={handleDelete}>
              Удалить карту из проекта
            </button>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn btn-danger" onClick={onClose}>
                Отмена
              </button>
              <button type="submit" className="btn-primary" disabled={busy}>
                Сохранить свойства
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};

