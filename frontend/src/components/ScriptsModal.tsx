import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type {
  ProjectSummary,
  ScriptApplicability,
  ScriptCandidatesResponse,
  ScriptTransferMode,
} from '../types';

interface ScriptsModalProps {
  project: ProjectSummary;
  initialImportFile?: File | null;
  onExecuted: () => Promise<void> | void;
  onClose: () => void;
}

export const ScriptsModal: React.FC<ScriptsModalProps> = ({
  project,
  initialImportFile = null,
  onExecuted,
  onClose,
}) => {
  const [mode, setMode] = useState<'list' | 'create'>('list');
  const [scripts, setScripts] = useState<ScriptApplicability[]>([]);
  const [onlyApplicable, setOnlyApplicable] = useState<boolean>(true);
  const [selectedId, setSelectedId] = useState<string>('');
  const [execModeOverride, setExecModeOverride] = useState<ScriptTransferMode>('absolute');
  const [newVersionName, setNewVersionName] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [infoMsg, setInfoMsg] = useState<string>('');
  const importRef = useRef<HTMLInputElement | null>(null);

  // --- Create WinOLS Script state ---
  const [candidates, setCandidates] = useState<ScriptCandidatesResponse | null>(null);
  const [scriptName, setScriptName] = useState<string>(
    `WinOLS (${project.name.slice(0, 32)} - ${project.ecu_info.sw_number || 'MOD'})`
  );
  const [scriptDesc, setScriptDesc] = useState<string>('');
  const [selAreas, setSelAreas] = useState<Set<number>>(new Set());
  const [selMaps, setSelMaps] = useState<Set<string>>(new Set());
  const [transferMode, setTransferMode] = useState<ScriptTransferMode>('absolute');
  const [allowOverride, setAllowOverride] = useState<boolean>(true);
  const [transferMapStruct, setTransferMapStruct] = useState<boolean>(false);
  const [reqSwMatch, setReqSwMatch] = useState<boolean>(false);
  const [reqSizeMatch, setReqSizeMatch] = useState<boolean>(true);
  const [maxShift, setMaxShift] = useState<string>('0');
  const [tolPct, setTolPct] = useState<string>('0');

  const loadScripts = useCallback(async () => {
    setBusy(true);
    setErrorMsg('');
    try {
      const list = await api.listScripts(project.id);
      setScripts(list);
      const firstMatch = list.find((s) => s.applicable) ?? list[0];
      if (firstMatch) {
        setSelectedId((prev) => (list.some((x) => x.script_id === prev) ? prev : firstMatch.script_id));
      } else {
        setSelectedId('');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [project.id]);

  useEffect(() => {
    void loadScripts();
  }, [loadScripts]);

  useEffect(() => {
    if (!initialImportFile) return;
    setBusy(true);
    api
      .importScriptFile(project.id, initialImportFile)
      .then(async (imported) => {
        setInfoMsg(`Скрипт «${imported.name}» добавлен в библиотеку.`);
        await loadScripts();
        setSelectedId(imported.id);
      })
      .catch((err) => setErrorMsg(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  }, [initialImportFile, project.id, loadScripts]);

  const openCreateView = async () => {
    setBusy(true);
    setErrorMsg('');
    try {
      const cands = await api.getScriptCandidates(project.id);
      setCandidates(cands);
      setSelAreas(new Set(cands.data_areas.map((a) => a.index)));
      setSelMaps(new Set());
      setMode('create');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateScript = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!candidates) return;
    const areaRanges: [number, number][] = candidates.data_areas
      .filter((a) => selAreas.has(a.index))
      .map((a) => [a.start, a.end]);
    const mapIds = Array.from(selMaps);
    if (areaRanges.length === 0 && mapIds.length === 0) {
      setErrorMsg('Отметьте хотя бы одну изменённую область данных или карту.');
      return;
    }
    setBusy(true);
    setErrorMsg('');
    try {
      const created = await api.createScript(project.id, {
        name: scriptName.trim() || 'New WinOLS Script',
        description: scriptDesc.trim(),
        selected_area_ranges: areaRanges,
        selected_map_ids: mapIds,
        transfer_mode: transferMode,
        allow_mode_override: allowOverride,
        transfer_map_structure: transferMapStruct,
        require_sw_match: reqSwMatch,
        require_size_match: reqSizeMatch,
        max_offset_shift: Math.max(0, parseInt(maxShift, 10) || 0),
        value_tolerance_pct: Math.max(0, parseFloat(tolPct.replace(',', '.')) || 0),
      });
      setInfoMsg(`Скрипт «${created.name}.winolsskript» сохранён в библиотеку!`);
      setMode('list');
      await loadScripts();
      setSelectedId(created.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleExecute = async () => {
    const chosen = scripts.find((s) => s.script_id === selectedId);
    if (!chosen) return;
    if (!chosen.applicable) {
      setErrorMsg(`Нельзя применить скрипт: ${chosen.reason}`);
      return;
    }
    setBusy(true);
    setErrorMsg('');
    setInfoMsg('');
    try {
      const res = await api.executeScript(
        project.id,
        chosen.script_id,
        newVersionName.trim(),
        chosen.allow_mode_override ? execModeOverride : undefined
      );
      setInfoMsg(
        `Скрипт «${res.script_name}» выполнен! Версия: «${res.version_name}», изменено ${res.patched_bytes} байт (${res.patched_areas} обл.` +
          (res.detected_shift !== 0 ? `, сдвиг ${res.detected_shift >= 0 ? '+' : ''}0x${Math.abs(res.detected_shift).toString(16).toUpperCase()}` : '') +
          '). Можно сразу выполнить следующий скрипт (напр. EGR после DPF).'
      );
      setNewVersionName('');
      await onExecuted();
      await loadScripts();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm('Удалить выбранный скрипт из библиотеки?')) return;
    setBusy(true);
    try {
      await api.deleteScript(id);
      setInfoMsg('Скрипт удалён.');
      await loadScripts();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleImportFile = async (f: File) => {
    setBusy(true);
    setErrorMsg('');
    try {
      const imported = await api.importScriptFile(project.id, f);
      setInfoMsg(`Скрипт «${imported.name}» импортирован в библиотеку.`);
      await loadScripts();
      setSelectedId(imported.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const visibleScripts = onlyApplicable ? scripts.filter((s) => s.applicable) : scripts;
  const activeScript = scripts.find((s) => s.script_id === selectedId) ?? null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card wide" style={{ maxWidth: 820 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header-row">
          <h3>
            {mode === 'list'
              ? 'Скрипты WinOLS (F8) — Управление и автоприменение (.winolsskript)'
              : 'Создать WinOLS Script (.winolsskript)'}
          </h3>
          <button className="btn-secondary" onClick={onClose}>
            ✕ Закрыть
          </button>
        </div>

        {errorMsg && <div className="error-banner">{errorMsg}</div>}
        {infoMsg && <div className="ok-banner">{infoMsg}</div>}

        {mode === 'list' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <input
              ref={importRef}
              type="file"
              accept=".winolsskript,.json"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void handleImportFile(f);
              }}
            />

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <label className="winols-chk">
                <input
                  type="checkbox"
                  checked={onlyApplicable}
                  onChange={(e) => setOnlyApplicable(e.target.checked)}
                />
                <span>
                  Показывать только скрипты, подходящие к текущему проекту ({scripts.filter((s) => s.applicable).length} / {scripts.length})
                </span>
              </label>

              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy}
                  onClick={() => void openCreateView()}
                  title="Сохранить изменения активной версии (например DPF/EGR OFF) в новый скрипт"
                >
                  + Создать скрипт (Add...)
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => importRef.current?.click()}
                >
                  📥 Импорт .winolsskript
                </button>
              </div>
            </div>

            <div className="modal-table-wrap" style={{ maxHeight: 260, overflowY: 'auto' }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Дата</th>
                    <th>Подходит?</th>
                    <th>Название скрипта</th>
                    <th>ЭБУ / SW</th>
                    <th>Обл. / Байт</th>
                    <th>Статус проверки</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleScripts.length === 0 ? (
                    <tr>
                      <td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 18 }}>
                        {scripts.length === 0
                          ? 'Библиотека скриптов пуста. Внесите правки в рабочую версию (или импортируйте MOD-версию) и нажмите «+ Создать скрипт».'
                          : 'Нет подходящих скриптов для этой прошивки. Снимите галочку фильтра выше, чтобы увидеть всю базу.'}
                      </td>
                    </tr>
                  ) : (
                    visibleScripts.map((s) => {
                      const isSel = s.script_id === selectedId;
                      return (
                        <tr
                          key={s.script_id}
                          style={{
                            cursor: 'pointer',
                            background: isSel ? 'rgba(59, 130, 246, 0.22)' : undefined,
                          }}
                          onClick={() => {
                            setSelectedId(s.script_id);
                            setExecModeOverride(s.transfer_mode);
                          }}
                        >
                          <td className="mono" style={{ fontSize: 11 }}>{s.created_at}</td>
                          <td>
                            {s.applicable ? (
                              <span className="pill-valid">Да</span>
                            ) : (
                              <span className="pill-invalid">Нет</span>
                            )}
                          </td>
                          <td>
                            <strong>{s.name}</strong>
                          </td>
                          <td className="mono" style={{ fontSize: 11 }}>
                            {s.ecu_family || '—'} {s.sw_number ? `(${s.sw_number})` : ''}
                          </td>
                          <td className="mono" style={{ fontSize: 11 }}>
                            {s.areas_count} / {s.total_bytes} B
                          </td>
                          <td style={{ fontSize: 11, color: s.applicable ? '#86efac' : '#fca5a5' }}>
                            {s.reason}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            <div className="modal-section-box" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="form-grid">
                <label className="form-field">
                  <span>Имя новой версии (пусто = применить в текущую, ORI всегда защищён):</span>
                  <input
                    className="input-ctrl"
                    value={newVersionName}
                    onChange={(e) => setNewVersionName(e.target.value)}
                    placeholder={activeScript ? activeScript.name : 'например: DPF EGR OFF'}
                  />
                </label>

                <label className="form-field">
                  <span>Режим применения изменений:</span>
                  <select
                    className="select-ctrl"
                    disabled={!activeScript?.allow_mode_override}
                    value={execModeOverride}
                    onChange={(e) => setExecModeOverride(e.target.value as ScriptTransferMode)}
                  >
                    <option value="absolute">Абсолютные значения (Accept changes absolute)</option>
                    <option value="difference">Разница (Difference: MOD − ORI)</option>
                    <option value="percent">Процент (Percentual)</option>
                  </select>
                </label>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <div style={{ display: 'flex', gap: 6 }}>
                  {activeScript && (
                    <>
                      <a
                        className="btn btn-secondary"
                        href={api.getScriptDownloadUrl(activeScript.script_id)}
                        download
                      >
                        ⬇ Скачать .winolsskript
                      </a>
                      <button
                        type="button"
                        className="btn-danger"
                        disabled={busy}
                        onClick={() => void handleDelete(activeScript.script_id)}
                      >
                        🗑 Удалить
                      </button>
                    </>
                  )}
                </div>

                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy || !activeScript || !activeScript.applicable}
                  onClick={() => void handleExecute()}
                >
                  ▶ Выполнить скрипт (Execute)
                </button>
              </div>
            </div>
          </div>
        ) : (
          <form onSubmit={handleCreateScript} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="form-grid">
              <label className="form-field">
                <span>Название скрипта (имя файла .winolsskript):</span>
                <input
                  className="input-ctrl"
                  value={scriptName}
                  onChange={(e) => setScriptName(e.target.value)}
                  required
                />
              </label>
              <label className="form-field">
                <span>Описание (напр. DPF + EGR OFF DCM3.7):</span>
                <input
                  className="input-ctrl"
                  value={scriptDesc}
                  onChange={(e) => setScriptDesc(e.target.value)}
                />
              </label>
            </div>

            {candidates && candidates.total_changed_bytes === 0 ? (
              <div className="error-banner">
                В активной версии нет изменений относительно ORI. Сначала внесите правки или импортируйте
                модифицированную прошивку в «Экспорт / Версии».
              </div>
            ) : (
              <div className="form-grid">
                <div className="modal-section-box">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <h4 style={{ margin: 0 }}>
                      Изменённые области данных ({selAreas.size}/{candidates?.data_areas.length ?? 0})
                    </h4>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button
                        type="button"
                        className="btn-mini"
                        onClick={() =>
                          setSelAreas(new Set((candidates?.data_areas ?? []).map((a) => a.index)))
                        }
                      >
                        Все
                      </button>
                      <button type="button" className="btn-mini" onClick={() => setSelAreas(new Set())}>
                        Снять
                      </button>
                    </div>
                  </div>
                  <div style={{ maxHeight: 150, overflowY: 'auto' }}>
                    {(candidates?.data_areas ?? []).map((a) => (
                      <label key={a.index} className="winols-chk" style={{ display: 'flex', padding: '2px 0' }}>
                        <input
                          type="checkbox"
                          checked={selAreas.has(a.index)}
                          onChange={(e) => {
                            setSelAreas((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(a.index);
                              else next.delete(a.index);
                              return next;
                            });
                          }}
                        />
                        <span className="mono" style={{ fontSize: 11 }}>
                          0x{a.start.toString(16).toUpperCase().padStart(6, '0')} – 0x
                          {a.end.toString(16).toUpperCase().padStart(6, '0')} ({a.length} B)
                          {a.map_name ? ` • ${a.map_name}` : ''}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="modal-section-box">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <h4 style={{ margin: 0 }}>
                      Изменённые карты ({selMaps.size}/{candidates?.changed_maps.length ?? 0})
                    </h4>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button
                        type="button"
                        className="btn-mini"
                        onClick={() =>
                          setSelMaps(new Set((candidates?.changed_maps ?? []).map((m) => m.id)))
                        }
                      >
                        Все
                      </button>
                      <button type="button" className="btn-mini" onClick={() => setSelMaps(new Set())}>
                        Снять
                      </button>
                    </div>
                  </div>
                  <div style={{ maxHeight: 150, overflowY: 'auto' }}>
                    {(candidates?.changed_maps ?? []).length === 0 ? (
                      <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        Нет изменённых карт с описанием (изменения видны в областях данных слева).
                      </span>
                    ) : (
                      (candidates?.changed_maps ?? []).map((m) => (
                        <label key={m.id} className="winols-chk" style={{ display: 'flex', padding: '2px 0' }}>
                          <input
                            type="checkbox"
                            checked={selMaps.has(m.id)}
                            onChange={(e) => {
                              setSelMaps((prev) => {
                                const next = new Set(prev);
                                if (e.target.checked) next.add(m.id);
                                else next.delete(m.id);
                                return next;
                              });
                            }}
                          />
                          <span className="mono" style={{ fontSize: 11 }}>
                            0x{m.address.toString(16).toUpperCase()} {m.name} ({m.size})
                          </span>
                        </label>
                      ))
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="modal-section-box">
              <h4>Правила безопасности и поиска (как в WinOLS)</h4>
              <div className="form-grid">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <label className="winols-chk">
                    <input
                      type="checkbox"
                      checked={reqSizeMatch}
                      onChange={(e) => setReqSizeMatch(e.target.checked)}
                    />
                    <span>Требовать совпадение размера прошивки ({project.ecu_info.file_size} B)</span>
                  </label>
                  <label className="winols-chk">
                    <input
                      type="checkbox"
                      checked={reqSwMatch}
                      onChange={(e) => setReqSwMatch(e.target.checked)}
                    />
                    <span>
                      Требовать совпадение номера SW ({project.ecu_info.sw_number || 'не определён'})
                    </span>
                  </label>
                  <label className="winols-chk">
                    <input
                      type="checkbox"
                      checked={transferMapStruct}
                      onChange={(e) => setTransferMapStruct(e.target.checked)}
                    />
                    <span>Также переносить структуру отмеченных карт</span>
                  </label>
                  <label className="winols-chk">
                    <input
                      type="checkbox"
                      checked={allowOverride}
                      onChange={(e) => setAllowOverride(e.target.checked)}
                    />
                    <span>Разрешить выбор режима (абс./разн./%) при выполнении</span>
                  </label>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <label className="form-field">
                    <span>Режим переноса изменений:</span>
                    <select
                      className="select-ctrl"
                      value={transferMode}
                      onChange={(e) => setTransferMode(e.target.value as ScriptTransferMode)}
                    >
                      <option value="absolute">Transfer changes absolute</option>
                      <option value="difference">Transfer changes difference</option>
                      <option value="percent">Transfer changes percentual</option>
                    </select>
                  </label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <label className="form-field" style={{ flex: 1 }}>
                      <span>Макс. сдвиг адреса (байт):</span>
                      <input
                        type="number"
                        min={0}
                        className="input-ctrl mono"
                        value={maxShift}
                        onChange={(e) => setMaxShift(e.target.value)}
                        title="0 = точный адрес; например 2097152 для поиска по всей прошивке"
                      />
                    </label>
                    <label className="form-field" style={{ width: 120 }}>
                      <span>Допуск (%):</span>
                      <input
                        type="number"
                        min={0}
                        max={50}
                        step="0.5"
                        className="input-ctrl mono"
                        value={tolPct}
                        onChange={(e) => setTolPct(e.target.value)}
                      />
                    </label>
                  </div>
                </div>
              </div>
            </div>

            <div className="modal-actions" style={{ justifyContent: 'space-between' }}>
              <button type="button" className="btn-secondary" onClick={() => setMode('list')}>
                ← Назад к списку скриптов
              </button>
              <button
                type="submit"
                className="btn-primary"
                disabled={busy || !candidates || candidates.total_changed_bytes === 0}
              >
                💾 Сохранить скрипт (.winolsskript)
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

