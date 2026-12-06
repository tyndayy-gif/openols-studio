import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import type {
  BatchMathResult,
  DataAreaBlock,
  DtcTableScanResult,
  FileProtectionStatus,
  FunktionsrahmenItem,
  MapDefinition,
  MathOpType,
  OlsPluginInfo,
  ParallelMapCandidate,
  PercentMapCandidate,
  ProjectSummary,
} from '../types';

interface ProEngineeringModalProps {
  project: ProjectSummary;
  allProjects: ProjectSummary[];
  maps: MapDefinition[];
  selectedMapId: string | null;
  onJumpToAddress: (addr: number) => void;
  onSelectOrOpenMap: (map: MapDefinition) => void;
  onProjectMutated: () => Promise<void> | void;
  onReloadFull: () => Promise<void> | void;
  onClose: () => void;
}

type ProTab =
  | 'dtc_off'
  | 'parallel'
  | 'pct_hunter'
  | 'protection_damos'
  | 'funktionsrahmen'
  | 'ols_plugins'
  | 'batch';

export const ProEngineeringModal: React.FC<ProEngineeringModalProps> = ({
  project,
  allProjects,
  maps,
  selectedMapId,
  onJumpToAddress,
  onSelectOrOpenMap,
  onProjectMutated,
  onReloadFull,
  onClose,
}) => {
  const [tab, setTab] = useState<ProTab>('dtc_off');
  const [busy, setBusy] = useState<boolean>(false);
  const [statusNote, setStatusNote] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string>('');

  // 1. DTC Table State
  const [dtcScan, setDtcScan] = useState<DtcTableScanResult | null>(null);
  const [dtcFilter, setDtcFilter] = useState<string>('');

  // 7. Batch math across multiple maps (WinOLS batch)
  const [batchOp, setBatchOp] = useState<MathOpType>('percent');
  const [batchValue, setBatchValue] = useState<string>('10');
  const [batchSync, setBatchSync] = useState<boolean>(true);
  const [selectedTargets, setSelectedTargets] = useState<string[]>(maps.map((m) => m.id));
  const [batchResults, setBatchResults] = useState<BatchMathResult[]>([]);
  const [batchBusy, setBatchBusy] = useState<boolean>(false);

  // 2. Parallel Maps State
  const [baseMapId, setBaseMapId] = useState<string>(selectedMapId || maps[0]?.id || '');
  const [parallelList, setParallelList] = useState<ParallelMapCandidate[]>([]);
  const [checkedParAddrs, setCheckedParAddrs] = useState<Record<number, boolean>>({});
  const [spawnSeparate, setSpawnSeparate] = useState<boolean>(true);

  // 3. Blind %-Map Hunter State
  const [pctCandidates, setPctCandidates] = useState<PercentMapCandidate[]>([]);
  const [pctSearched, setPctSearched] = useState<boolean>(false);

  // 4. File Protection & Damos Transfer State
  const [protStatus, setProtStatus] = useState<FileProtectionStatus | null>(null);
  const [noreadToggle, setNoreadToggle] = useState<boolean>(true);
  const [watermarkText, setWatermarkText] = useState<string>('OpenOLS Pro Stage1');
  const otherProjects = useMemo(
    () => allProjects.filter((p) => p.id !== project.id),
    [allProjects, project.id]
  );
  const [donorProjId, setDonorProjId] = useState<string>(otherProjects[0]?.id || '');
  const [autoOffset, setAutoOffset] = useState<boolean>(true);
  const [manualOffsetHex, setManualOffsetHex] = useState<string>('0x0');

  // 5. Funktionsrahmen Glossary & 6. Installed OLS Plugins + Data Areas
  const [glossary, setGlossary] = useState<FunktionsrahmenItem[]>([]);
  const [glossaryQuery, setGlossaryQuery] = useState<string>('');
  const [olsPlugins, setOlsPlugins] = useState<OlsPluginInfo[]>([]);
  const [dataAreas, setDataAreas] = useState<DataAreaBlock[]>([]);

  useEffect(() => {
    api
      .getDtcTable(project.id)
      .then(setDtcScan)
      .catch(() => {});
    api
      .getProtection(project.id)
      .then((st) => {
        setProtStatus(st);
        setNoreadToggle(st.noread_active || true);
        if (st.watermark_text) setWatermarkText(st.watermark_text);
      })
      .catch(() => {});
    api
      .getFunktionsrahmen()
      .then(setGlossary)
      .catch(() => {});
    api
      .getPlugins()
      .then(setOlsPlugins)
      .catch(() => {});
    api
      .getDataAreas(project.id)
      .then(setDataAreas)
      .catch(() => {});
  }, [project.id]);

  const ensureEditableVersion = async (): Promise<boolean> => {
    if (project.active_version_id !== 'ori') return true;
    const target = project.versions.find((v) => v.id !== 'ori');
    if (!target) {
      setErrorMsg('Сначала создайте рабочую версию прошивки (ORI защищена от записи).');
      return false;
    }
    await api.switchVersion(project.id, target.id);
    await onReloadFull();
    return true;
  };

  /* ---- Tab 1 Handlers: DTC Table & 1-Click DTC OFF ---- */
  const handleToggleDtcs = async (codes: string[], enable: boolean, createMaps = false) => {
    if (codes.length > 0 && !(await ensureEditableVersion())) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const updated = await api.modifyDtcTable(project.id, codes, enable, createMaps);
      setDtcScan(updated);
      if (createMaps) {
        await onReloadFull();
        setStatusNote('Карты «Map P-code» и «DTC Mask» добавлены в дерево проекта.');
      } else {
        await onProjectMutated();
        setStatusNote(
          enable
            ? `Восстановлено заводское состояние ошибок: ${codes.join(', ')}`
            : `Отключены коды ошибок (DTC OFF): ${codes.join(', ')}`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const filteredDtcs = useMemo(() => {
    if (!dtcScan) return [];
    const q = dtcFilter.trim().toLowerCase();
    if (!q) return dtcScan.entries;
    return dtcScan.entries.filter(
      (e) => e.code.toLowerCase().includes(q) || e.description.toLowerCase().includes(q)
    );
  }, [dtcScan, dtcFilter]);

  /* ---- Tab 2 Handlers: Parallel Maps ---- */
  const handleRunParallelScan = async (targetMapId?: string) => {
    const mid = targetMapId || baseMapId;
    if (!mid) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const res = await api.scanParallelMaps(project.id, mid);
      setParallelList(res);
      const nextChecked: Record<number, boolean> = {};
      for (const c of res) nextChecked[c.address] = true;
      setCheckedParAddrs(nextChecked);
      setStatusNote(`Найдено параллельных карт той же структуры: ${res.length}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleLinkParallel = async () => {
    if (!baseMapId) return;
    const chosen = Object.entries(checkedParAddrs)
      .filter(([, v]) => v)
      .map(([k]) => Number(k));
    setBusy(true);
    setErrorMsg('');
    try {
      await api.linkParallelMaps(project.id, baseMapId, chosen, spawnSeparate);
      await onReloadFull();
      setStatusNote(
        `Связана группа параллельных карт (${chosen.length + 1}/${chosen.length + 1}) для синхронного редактирования.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  /* ---- Tab 3 Handlers: Blind %-Map Hunter ---- */
  const handleScanPercentMaps = async () => {
    setBusy(true);
    setErrorMsg('');
    try {
      const list = await api.scanPercentMaps(project.id);
      setPctCandidates(list);
      setPctSearched(true);
      setStatusNote(`Найдено процентных карт (8192 / 10000 = 100%): ${list.length}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreatePercentMap = async (cand: PercentMapCandidate) => {
    setBusy(true);
    try {
      const created = await api.createMapFromSelection(project.id, {
        name: cand.suggested_name,
        category: 'Percent % Maps (Auto)',
        unit: '%',
        address: cand.address,
        rows: cand.rows,
        cols: cand.cols,
        data_type: 'u16',
        byte_order: project.ecu_info.suggested_byte_order,
        factor: cand.factor,
        offset: 0.0,
        precision: 1,
      });
      await onReloadFull();
      onSelectOrOpenMap(created);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  /* ---- Tab 4 Handlers: NOREAD Protection & Damos Transfer ---- */
  const handleApplyProtection = async (enableNr: boolean, wm: string) => {
    if (!(await ensureEditableVersion())) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const st = await api.setProtection(project.id, enableNr, wm);
      setProtStatus(st);
      await onProjectMutated();
      setStatusNote(
        st.noread_active
          ? `Защита NOREAD установлена по адресу 0x${(st.noread_address ?? 0)
              .toString(16)
              .toUpperCase()}.`
          : 'Маркеры защиты NOREAD удалены (возвращён сток в области паддинга).'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  /* ---- Tab 7 Handlers: Batch Math across multiple maps ---- */
  const handleBatchApply = async () => {
    if (!(await ensureEditableVersion())) return;
    setBatchBusy(true);
    setErrorMsg('');
    setBatchResults([]);
    try {
      const value = parseFloat(batchValue.replace(',', '.')) || 0;
      const targets = selectedTargets.map((mapId) => ({ map_id: mapId }));
      const cells: [number, number][] = [];
      const res = await api.batchMapMath(
        project.id,
        batchOp,
        value,
        cells,
        batchSync,
        targets
      );
      setBatchResults(res);
      await onProjectMutated();
      setStatusNote(
        `Пакетная операция "${batchOp}" (${value}) применена к ${res.length} картам. Изменено ячеек: ${res.reduce((s, r) => s + r.modified_cells, 0)}.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBatchBusy(false);
    }
  };

  const handleTransferDonorMappack = async () => {
    if (!donorProjId) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const manualParsed = parseInt(manualOffsetHex.replace(/^0x/i, ''), 16) || 0;
      const res = await api.transferMappack(project.id, donorProjId, autoOffset, manualParsed);
      await onReloadFull();
      const sign = res.applied_offset >= 0 ? '+' : '-';
      setStatusNote(
        `Перенесено карт: ${res.transferred_maps} (авто-сдвиг ${sign}0x${Math.abs(res.applied_offset)
          .toString(16)
          .toUpperCase()}, достоверность ${Math.round(res.confidence * 100)}%).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const filteredGlossary = useMemo(() => {
    const q = glossaryQuery.trim().toLowerCase();
    if (!q) return glossary;
    return glossary.filter(
      (g) =>
        g.code.toLowerCase().includes(q) ||
        g.ecu_platform.toLowerCase().includes(q) ||
        g.title_ru.toLowerCase().includes(q) ||
        g.safety_note.toLowerCase().includes(q)
    );
  }, [glossary, glossaryQuery]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card wide" style={{ width: 940 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header-row">
          <h3>⚡ Инженерный центр WinOLS Pro: Таблица DTC • Параллельные карты • %-Охотник • Защита NOREAD</h3>
          <button className="btn-secondary" onClick={onClose}>
            ✕ Закрыть
          </button>
        </div>

        <div className="toolbar-group">
          {(
            [
              ['dtc_off', '1. Таблица ошибок (DTC OFF)'],
              ['parallel', '2. Параллельные карты (Sync)'],
              ['pct_hunter', '3. Поиск %-карт без Damos'],
              ['protection_damos', '4. Защита NOREAD & Damos'],
              ['funktionsrahmen', '5. Funktionsrahmen'],
              ['ols_plugins', '6. Плагины OLS & Память'],
              ['batch', '7. Пакетная мат.операция (все карты)'],
            ] as [ProTab, string][]
          ).map(([t, label]) => (
            <button
              key={t}
              className={`btn-mini ${tab === t ? 'active' : ''}`}
              onClick={() => {
                setTab(t);
                setErrorMsg('');
                setStatusNote('');
              }}
            >
              {label}
            </button>
          ))}
        </div>

        {errorMsg && <div className="error-banner">{errorMsg}</div>}
        {statusNote && <div className="info-callout">{statusNote}</div>}

        {/* TAB 1: AUTOMATIC DTC TABLE & 1-CLICK DTC OFF */}
        {tab === 'dtc_off' && (
          <div className="modal-section-box">
            {dtcScan?.detected ? (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <div>
                    <strong>Автоматически найдена матрица кодов ошибок OBD-II:</strong>{' '}
                    <code>0x{dtcScan.codes_table_address.toString(16).toUpperCase()}</code>
                    {dtcScan.mask_table_address !== null && (
                      <>
                        {' '}• Маска свитчей:{' '}
                        <code>0x{dtcScan.mask_table_address.toString(16).toUpperCase()}</code>
                      </>
                    )}
                    {' '}• Кодов: <strong>{dtcScan.total_codes}</strong> (Отключено:{' '}
                    <strong style={{ color: '#fbbf24' }}>{dtcScan.disabled_count}</strong>)
                  </div>
                  <div className="toolbar-group">
                    <button
                      className="btn-mini active"
                      disabled={busy}
                      onClick={() => void handleToggleDtcs([], true, true)}
                      title="Создать синхронные 1D-карты Map P-code (1×N) и DTC Mask (1×N) в дереве проекта"
                    >
                      + Вынести Map P-code &amp; Mask в дерево
                    </button>
                    <button
                      className="btn-mini"
                      disabled={busy}
                      onClick={() =>
                        void handleToggleDtcs(
                          ['P0400', 'P0401', 'P0402', 'P0403', 'P0404', 'P0489', 'P0490'],
                          false
                        )
                      }
                    >
                      EGR DTC OFF
                    </button>
                    <button
                      className="btn-mini"
                      disabled={busy}
                      onClick={() => void handleToggleDtcs(['ALL'], true)}
                    >
                      ↺ Включить все (ORI)
                    </button>
                  </div>
                </div>

                <input
                  className="input-ctrl"
                  placeholder="Быстрый фильтр по коду или системе (например: P0400, EGR, DPF, наддув, MAF)..."
                  value={dtcFilter}
                  onChange={(e) => setDtcFilter(e.target.value)}
                />

                <div style={{ maxHeight: 330, overflowY: 'auto' }}>
                  <table className="cs-table">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Код DTC</th>
                        <th>Расшифровка неисправности</th>
                        <th>Адрес кода / маски</th>
                        <th>Статус</th>
                        <th>Действие</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredDtcs.map((ent) => (
                        <tr key={ent.index}>
                          <td className="mono">{ent.index + 1}</td>
                          <td className="mono">
                            <strong>{ent.code}</strong>
                          </td>
                          <td>{ent.description}</td>
                          <td className="mono" style={{ fontSize: 11 }}>
                            <span
                              style={{ cursor: 'pointer', color: '#7dd3fc', textDecoration: 'underline' }}
                              onClick={() => {
                                onJumpToAddress(ent.code_address);
                                onClose();
                              }}
                            >
                              0x{ent.code_address.toString(16).toUpperCase()}
                            </span>
                            {ent.mask_address !== null &&
                              ` / 0x${ent.mask_address.toString(16).toUpperCase()} [${ent.mask_value}]`}
                          </td>
                          <td>
                            <span className={ent.enabled ? 'pill-valid' : 'pill-invalid'}>
                              {ent.enabled ? 'ON (Активна)' : 'DTC OFF'}
                            </span>
                          </td>
                          <td>
                            {ent.enabled ? (
                              <button
                                className="btn-mini danger"
                                disabled={busy}
                                onClick={() => void handleToggleDtcs([ent.code], false)}
                              >
                                Отключить
                              </button>
                            ) : (
                              <button
                                className="btn-mini"
                                disabled={busy}
                                onClick={() => void handleToggleDtcs([ent.code], true)}
                              >
                                Включить ORI
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <div className="empty-sidebar-hint">
                Сплошной блок SAE J2012 P-кодов не обнаружен автоматически — воспользуйтесь точным
                поиском одиночного кода в окне «Поиск / DTC (Ctrl+F)».
              </div>
            )}
          </div>
        )}

        {/* TAB 2: PARALLEL MAPS SYNC ENGINE */}
        {tab === 'parallel' && (
          <div className="modal-section-box">
            <p className="muted-note">
              Функция <strong>«Параллельные карты»</strong> находит все родственные таблицы такой же
              размерности и формы во всех кодовых банках или температурных режимах (например, серия карт{' '}
              <code>SOI</code> или <code>Torque Limiter МКПП/АКПП</code>) и связывает их для синхронного
              редактирования в один клик.
            </p>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <select
                className="select-ctrl"
                style={{ flex: 1, minWidth: 260 }}
                value={baseMapId}
                onChange={(e) => {
                  setBaseMapId(e.target.value);
                  void handleRunParallelScan(e.target.value);
                }}
              >
                {maps.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.cols}×{m.rows} @ 0x{m.address.toString(16).toUpperCase()})
                  </option>
                ))}
              </select>
              <button
                className="btn btn-primary"
                disabled={busy || !baseMapId}
                onClick={() => void handleRunParallelScan()}
              >
                🔍 Найти параллельные карты
              </button>
            </div>

            {parallelList.length > 0 && (
              <>
                <table className="cs-table">
                  <thead>
                    <tr>
                      <th>Выбор</th>
                      <th>Адрес параллельной карты</th>
                      <th>Корреляция профиля</th>
                      <th>Диапазон значений</th>
                      <th>Статус</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parallelList.map((c) => (
                      <tr key={c.address}>
                        <td>
                          <input
                            type="checkbox"
                            checked={!!checkedParAddrs[c.address]}
                            onChange={(e) =>
                              setCheckedParAddrs((prev) => ({
                                ...prev,
                                [c.address]: e.target.checked,
                              }))
                            }
                          />
                        </td>
                        <td className="mono">
                          <strong>0x{c.address.toString(16).toUpperCase()}</strong>
                        </td>
                        <td className="mono">{c.similarity}%</td>
                        <td className="mono">
                          {c.min_phys} … {c.max_phys} (средн. {c.mean_phys})
                        </td>
                        <td>
                          {c.already_linked ? (
                            <span className="pill-valid">Связана</span>
                          ) : (
                            <span className="mono-badge">Новая</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={spawnSeparate}
                      onChange={(e) => setSpawnSeparate(e.target.checked)}
                    />
                    <span>Также вынести все параллельные карты в отдельную папку дерева проекта</span>
                  </label>
                  <button className="btn btn-success" disabled={busy} onClick={handleLinkParallel}>
                    🔗 Связать выбранные параллельные карты
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {/* TAB 3: FAST %-MAP HUNTER WITHOUT DAMOS */}
        {tab === 'pct_hunter' && (
          <div className="modal-section-box">
            <p className="muted-note">
              Быстрый поиск таблиц управления в процентах (скважность клапанов <code>EGR / VNT N75</code>,
              дроссель, педаль, момент в <code>%</code>) без Damos по характерным квантованиям{' '}
              <code>8192 (0x2000 = 100.00%)</code> и <code>10000 (0x2710 = 100.00%)</code>.
            </p>
            <div>
              <button className="btn btn-primary" disabled={busy} onClick={handleScanPercentMaps}>
                ⚡ Сканировать прошивку на %-карты (8192 / 10000)
              </button>
            </div>

            {pctSearched && pctCandidates.length === 0 ? (
              <div className="empty-sidebar-hint">
                Новых неразмеченных %-матриц (сверх уже добавленных в дерево карт) не обнаружено.
              </div>
            ) : (
              pctCandidates.length > 0 && (
                <table className="cs-table">
                  <thead>
                    <tr>
                      <th>Адрес</th>
                      <th>Размер</th>
                      <th>Квантование 100%</th>
                      <th>Множитель</th>
                      <th>Диапазон %</th>
                      <th>Действие</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pctCandidates.map((c) => (
                      <tr key={c.address}>
                        <td className="mono">
                          <strong>0x{c.address.toString(16).toUpperCase()}</strong>
                        </td>
                        <td className="mono">
                          {c.cols}×{c.rows}
                        </td>
                        <td className="mono">
                          {c.raw_ceiling} (0x{c.raw_ceiling.toString(16).toUpperCase()})
                        </td>
                        <td className="mono">{c.factor}</td>
                        <td className="mono">
                          {c.min_pct}% … {c.max_pct}%
                        </td>
                        <td>
                          <button
                            className="btn-mini active"
                            disabled={busy}
                            onClick={() => void handleCreatePercentMap(c)}
                          >
                            + Создать %-карту и открыть
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )
            )}
          </div>
        )}

        {/* TAB 4: FILE PROTECTION (NOREAD) & CROSS-REVISION DAMOS TRANSFER */}
        {tab === 'protection_damos' && (
          <div className="form-grid">
            <div className="modal-section-box">
              <h4>Защита тюнинга от считывания по OBD (NOREAD)</h4>
              <p className="muted-note">
                Встраивает сигнатуру <code>NOREAD</code> и авторскую метку калибровщика в безопасную
                пустую область <code>0xFF</code>, блокируя чтение прошивки через диагностический разъём в
                загрузчиках, поддерживающих стандарт защиты тюнеров.
              </p>
              <div className="ecu-badge-card">
                <div className="ecu-kv">
                  <span>Статус NOREAD:</span>
                  <span>
                    {protStatus?.noread_active
                      ? `АКТИВЕН @ 0x${(protStatus.noread_address ?? 0).toString(16).toUpperCase()}`
                      : 'Не установлен'}
                  </span>
                </div>
                <div className="ecu-kv">
                  <span>Водяной знак автора:</span>
                  <span>{protStatus?.watermark_text || '—'}</span>
                </div>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={noreadToggle}
                  onChange={(e) => setNoreadToggle(e.target.checked)}
                />
                <span>Включить маркер блокировки OBD-чтения (NOREAD)</span>
              </label>
              <div className="form-field">
                <label>Подпись / Водяной знак калибровщика:</label>
                <input
                  className="input-ctrl mono"
                  value={watermarkText}
                  onChange={(e) => setWatermarkText(e.target.value)}
                  placeholder="OpenOLS Tuning Studio"
                />
              </div>
              <div className="toolbar-group">
                <button
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => void handleApplyProtection(noreadToggle, watermarkText)}
                >
                  🛡 Записать защиту в рабочую версию
                </button>
                {protStatus?.noread_active && (
                  <button
                    className="btn btn-danger"
                    disabled={busy}
                    onClick={() => void handleApplyProtection(false, '')}
                  >
                    Снять защиту
                  </button>
                )}
              </div>
            </div>

            <div className="modal-section-box">
              <h4>Умный перенос карт из проекта-донора / Damos</h4>
              <p className="muted-note">
                Автоматически вычисляет байтовое смещение <code>±Offset</code> между двумя ревизиями софта
                методом корреляции опорных анкеров и переносит все карты с осями в текущий проект.
              </p>
              {otherProjects.length === 0 ? (
                <div className="empty-sidebar-hint">
                  Откройте второй проект с размеченными картами / Damos, чтобы перенести его разметку в
                  текущий софт.
                </div>
              ) : (
                <>
                  <div className="form-field">
                    <label>Проект-источник карт (Damos / Донор):</label>
                    <select
                      className="select-ctrl"
                      value={donorProjId}
                      onChange={(e) => setDonorProjId(e.target.value)}
                    >
                      {otherProjects.map((op) => (
                        <option key={op.id} value={op.id}>
                          {op.name} ({op.maps_count} карт)
                        </option>
                      ))}
                    </select>
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={autoOffset}
                      onChange={(e) => setAutoOffset(e.target.checked)}
                    />
                    <span>Автоматически вычислить сдвиг адресов (±Offset)</span>
                  </label>
                  {!autoOffset && (
                    <div className="form-field">
                      <label>Ручной сдвиг адреса (HEX):</label>
                      <input
                        className="input-ctrl mono"
                        value={manualOffsetHex}
                        onChange={(e) => setManualOffsetHex(e.target.value)}
                      />
                    </div>
                  )}
                  <button
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={handleTransferDonorMappack}
                  >
                    ⇄ Перенести карты с пересчётом адресов
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        {/* TAB 5: OEM FUNKTIONSRAHMEN REFERENCE */}
        {tab === 'funktionsrahmen' && (
          <div className="modal-section-box">
            <input
              className="input-ctrl"
              placeholder="Поиск по идентификатору (KFMIRL, LDRXN, LAMFA, Simos 18, EGT, SVBL, SOI, Denso)..."
              value={glossaryQuery}
              onChange={(e) => setGlossaryQuery(e.target.value)}
            />
            <div style={{ maxHeight: 350, overflowY: 'auto' }}>
              <table className="cs-table">
                <thead>
                  <tr>
                    <th>ID / Карта</th>
                    <th>ЭБУ</th>
                    <th>Назначение и физический смысл</th>
                    <th>Коэфф. / Ед.</th>
                    <th>Инженерный допуск</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredGlossary.map((g) => (
                    <tr key={g.code}>
                      <td className="mono">
                        <strong style={{ color: '#7dd3fc' }}>{g.code}</strong>
                      </td>
                      <td>{g.ecu_platform}</td>
                      <td>{g.title_ru}</td>
                      <td className="mono">{g.typical_factor}</td>
                      <td style={{ color: '#fde68a', fontSize: 11.5 }}>{g.safety_note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 6: MODULAR OLS PLUGINS REGISTRY & DATA AREAS (OLS220..OLS1012 + OLS540/550) */}
        {tab === 'ols_plugins' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="modal-section-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <div>
                  <h4>Установленные модули и плагины OpenOLS (эквиваленты EVC OLS220–OLS1012)</h4>
                  <p className="muted-note">
                    Все модули контрольных сумм, импорта форматов (<code>.A2L / .DAM / .XDF / INCA .DCM</code>) и
                    автоперевода карт уже встроены в ядро без платных лицензионных баллов.
                  </p>
                </div>
                <button
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      const res = await api.translateDamosDeRu(project.id);
                      await onReloadFull();
                      setStatusNote(
                        `OLS540: Переведено немецких терминов Damos на русский: ${res.translated_maps} из ${res.total_maps} карт.`
                      );
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  🌐 OLS540: Перевести немецкий Damos (DE → RU)
                </button>
              </div>

              <div style={{ maxHeight: 205, overflowY: 'auto' }}>
                <table className="cs-table">
                  <thead>
                    <tr>
                      <th>Код модуля</th>
                      <th>Тип</th>
                      <th>Модуль</th>
                      <th>Поддерживаемые блоки и форматы</th>
                      <th>Статус</th>
                    </tr>
                  </thead>
                  <tbody>
                    {olsPlugins.map((pl) => (
                      <tr key={pl.code}>
                        <td className="mono">
                          <strong>{pl.code}</strong>
                        </td>
                        <td>{pl.category}</td>
                        <td>{pl.name}</td>
                        <td style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>{pl.supported_targets}</td>
                        <td>
                          <span className="pill-valid">АКТИВЕН</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="modal-section-box">
              <h4>OLS550: Разметка областей памяти Flash (Data Areas)</h4>
              <div style={{ maxHeight: 150, overflowY: 'auto' }}>
                <table className="cs-table">
                  <thead>
                    <tr>
                      <th>Диапазон адресов</th>
                      <th>Размер</th>
                      <th>Назначение сегмента памяти</th>
                      <th>Заполнение</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dataAreas.map((da) => (
                      <tr key={da.start_address}>
                        <td
                          className="mono"
                          style={{ cursor: 'pointer', color: '#7dd3fc' }}
                          onClick={() => {
                            onJumpToAddress(da.start_address);
                            onClose();
                          }}
                        >
                          0x{da.start_address.toString(16).toUpperCase().padStart(6, '0')} – 0x
                          {da.end_address.toString(16).toUpperCase().padStart(6, '0')}
                        </td>
                        <td className="mono">{da.size_kb} KB</td>
                        <td>{da.title}</td>
                        <td className="mono">{da.fill_percent}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* TAB 7: BATCH MATH ACROSS MULTIPLE MAPS */}
      {tab === 'batch' && (
        <div className="form-grid">
          <div className="modal-section-box">
            <h4>Пакетная математическая операция (все карты проекта)</h4>
            <p className="muted-note">
              Применяет одну операцию сразу ко всем выделенным картам проекта (как в WinOLS «Math → All»).
            </p>
            <div className="form-grid">
              <label className="form-field">
                <span>Операция:</span>
                <select
                  className="select-ctrl"
                  value={batchOp}
                  onChange={(e) => setBatchOp(e.target.value as MathOpType)}
                >
                  <option value="add">+ Прибавить</option>
                  <option value="multiply">× Умножить</option>
                  <option value="percent">+ % Процент</option>
                  <option value="set">= Задать</option>
                  <option value="smooth">Сгладить</option>
                  <option value="restore_ori">↺ Сток ORI</option>
                </select>
              </label>
              <label className="form-field">
                <span>Значение:</span>
                <input
                  className="input-ctrl mono"
                  value={batchValue}
                  onChange={(e) => setBatchValue(e.target.value)}
                />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={batchSync}
                  onChange={(e) => setBatchSync(e.target.checked)}
                />
                <span>Синхронизировать дубликаты Codeblock</span>
              </label>
            </div>
            <div className="modal-section-box">
              <h4>Целевые карты</h4>
              <div style={{ maxHeight: 230, overflowY: 'auto', padding: 6, background: '#0b1019', borderRadius: 4 }}>
                {maps.map((m) => (
                  <label key={m.id} style={{ display: 'block', marginBottom: 3, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={selectedTargets.includes(m.id)}
                      onChange={(e) => {
                        const id = m.id;
                        setSelectedTargets(e.target.checked ? [...selectedTargets, id] : selectedTargets.filter((x) => x !== id));
                      }}
                    />
                    {m.name} <span className="mono" style={{ opacity: 0.6 }}>({m.cols}×{m.rows} @ 0x{m.address.toString(16).toUpperCase().padStart(5, '0')})</span>
                  </label>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                <button
                  type="button"
                  className="btn-mini"
                  onClick={() => setSelectedTargets(maps.map((m) => m.id))}
                >
                  Выбрать все
                </button>
                <button type="button" className="btn-mini" onClick={() => setSelectedTargets([])}>
                  Снять всё
                </button>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <button
                className="btn btn-primary"
                disabled={batchBusy || selectedTargets.length === 0}
                onClick={handleBatchApply}
              >
                🚀 Применить ко всем выделенным
              </button>
              {batchResults.length > 0 && (
                <span className="muted-note" style={{ marginTop: 2, display: 'block' }}>
                  Готово. Изменено ячеек: {batchResults.reduce((s, r) => s + r.modified_cells, 0)} из {batchResults.length} карт.
                </span>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

