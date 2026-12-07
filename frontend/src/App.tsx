import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Binary,
  Box,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Columns2,
  Cpu,
  Download,
  FileSpreadsheet,
  FolderPlus,
  LayoutGrid,
  Layers,
  Radar,
  Redo2,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  Undo2,
  Wrench,
} from 'lucide-react';
import { API_BASE, api } from './api';
import { ChecksumModal } from './components/ChecksumModal';
import {
  DefinitionsModal,
  ExportAndVersionsModal,
  MapPropertiesModal,
} from './components/Dialogs';
import { DualCompareWorkspace } from './components/DualCompareWorkspace';
import { HexViewer } from './components/HexViewer';
import { MapEditorWorkspace } from './components/MapEditorWorkspace';
import { MdiDesktopWorkspace } from './components/MdiDesktopWorkspace';
import { Oscilloscope2D } from './components/Oscilloscope2D';
import { ProEngineeringModal } from './components/ProEngineeringModal';
import { ScriptsModal } from './components/ScriptsModal';
import { SearchModal } from './components/SearchModal';
import type {
  ByteOrder,
  ChecksumBlockResult,
  DataType,
  DiffRange,
  MapDefinition,
  ProjectSummary,
} from './types';

type WorkspaceTab = 'mdi_desktop' | 'map_editor' | 'dual_compare' | 'scope_2d' | 'hex';

class WorkspaceErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return (
        <div className="empty-workspace-card">
          <h2>Ошибка отображения панели</h2>
          <p className="mono">{this.state.error.message}</p>
          <button
            className="btn btn-primary"
            style={{ marginTop: 12 }}
            onClick={() => this.setState({ error: null })}
          >
            Перезагрузить панель
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export const App: React.FC = () => {
  const fileUploadRef = useRef<HTMLInputElement | null>(null);
  const openMapInMdiRef = useRef<((map: MapDefinition) => void) | null>(null);
  const openHexInMdiRef = useRef<((projId: string, verId: string, title: string) => void) | null>(null);

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProject, setActiveProject] = useState<ProjectSummary | null>(null);
  const [maps, setMaps] = useState<MapDefinition[]>([]);
  const [checksums, setChecksums] = useState<ChecksumBlockResult[]>([]);
  const [diffs, setDiffs] = useState<DiffRange[]>([]);
  const [samplesDir, setSamplesDir] = useState<string>('');

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('mdi_desktop');
  const [selectedMapId, setSelectedMapId] = useState<string | null>(null);

  const [cursorAddress, setCursorAddress] = useState<number>(0x60000);
  const [viewDataType, setViewDataType] = useState<DataType>('u16');
  const [viewByteOrder, setViewByteOrder] = useState<ByteOrder>('lohi');
  const [refreshTrigger, setRefreshTrigger] = useState<number>(0);

  const [mapSearch, setMapSearch] = useState<string>('');
  const [dimFilter, setDimFilter] = useState<'all' | 3 | 2 | 1>('all');
  const [collapsedCats, setCollapsedCats] = useState<Record<string, boolean>>({});

  const [defsModalOpen, setDefsModalOpen] = useState<boolean>(false);
  const [droppedDefsFile, setDroppedDefsFile] = useState<File | null>(null);
  const [globalDragActive, setGlobalDragActive] = useState<boolean>(false);
  const [csModalOpen, setCsModalOpen] = useState<boolean>(false);
  const [exportModalOpen, setExportModalOpen] = useState<boolean>(false);
  const [searchModalOpen, setSearchModalOpen] = useState<boolean>(false);
  const [proModalOpen, setProModalOpen] = useState<boolean>(false);
  const [scriptsModalOpen, setScriptsModalOpen] = useState<boolean>(false);
  const [droppedScriptFile, setDroppedScriptFile] = useState<File | null>(null);
  const [editingMapDef, setEditingMapDef] = useState<MapDefinition | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem('openols_sidebar_open') !== 'false';
    } catch {
      return true;
    }
  });
  const [ecuInfoOpen, setEcuInfoOpen] = useState<boolean>(true);

  const toggleSidebar = useCallback(() => {
    setSidebarOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('openols_sidebar_open', String(next));
      } catch {}
      return next;
    });
  }, []);

  const [statusMsg, setStatusMsg] = useState<string>('Подключение к вычислительному ядру OpenOLS...');
  const [uiError, setUiError] = useState<string>('');
  const [isBusy, setIsBusy] = useState<boolean>(false);

  const loadProjectFull = useCallback(
    async (projectId: string, preserveSelectedMap = true) => {
      setStatusMsg('Загрузка проекта, калибровок и контрольных сумм...');
      const [summary, projMaps, diffRes, csList, allProjects] = await Promise.all([
        api.getProject(projectId),
        api.listMaps(projectId),
        api.getDiffs(projectId, 'ori'),
        api.getChecksums(projectId),
        api.listProjects(),
      ]);

      setProjects(allProjects);
      setActiveProject(summary);
      setMaps(projMaps);
      setDiffs(diffRes.ranges);
      setChecksums(csList);
      setViewByteOrder(summary.ecu_info.suggested_byte_order);
      setViewDataType(summary.ecu_info.suggested_data_type);

      setSelectedMapId((prevSelected) => {
        const nextMap =
          (preserveSelectedMap && projMaps.find((m) => m.id === prevSelected)) ||
          projMaps.find((m) => m.dimensions === 3) ||
          projMaps[0] ||
          null;
        if (nextMap) {
          setCursorAddress(nextMap.address);
          return nextMap.id;
        }
        return null;
      });

      setRefreshTrigger((n) => n + 1);
      setStatusMsg(`Открыт проект: ${summary.name}`);
    },
    []
  );

  const refreshAfterMutation = useCallback(async (projectId: string) => {
    const [summary, diffRes, csList, allProjects] = await Promise.all([
      api.getProject(projectId),
      api.getDiffs(projectId, 'ori'),
      api.getChecksums(projectId),
      api.listProjects(),
    ]);
    setProjects(allProjects);
    setActiveProject(summary);
    setDiffs(diffRes.ranges);
    setChecksums(csList);
    setRefreshTrigger((n) => n + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connectAndInit = async () => {
      try {
        const health = await api.health();
        if (cancelled) return;
        setUiError('');
        setSamplesDir(health.samples_dir);
        const list = await api.listProjects();
        if (cancelled) return;
        setProjects(list);
        if (list.length > 0) {
          await loadProjectFull(list[0].id, false);
        } else {
          const demo = await api.createDemoProject(true);
          if (!cancelled) {
            await loadProjectFull(demo.id, false);
          }
        }
      } catch (e: unknown) {
        if (cancelled) return;
        const msg = e instanceof Error ? e.message : String(e);
        setStatusMsg(`Ожидание запуска ядра Python FastAPI (${API_BASE})...`);
        setUiError(
          `Нет ответа от вычислительного ядра (${API_BASE}): ${msg}. Проверьте, что приложение запущено через Start_OpenOLS_Desktop.bat или Start_OpenOLS_Web.bat.`
        );
        retryTimer = setTimeout(connectAndInit, 2000);
      }
    };

    void connectAndInit();
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [loadProjectFull]);

  const handleCreateDemo = async () => {
    setIsBusy(true);
    setUiError('');
    setStatusMsg('Генерация эталонного демо-проекта Bosch EDC15C2 2.0 HDi (ORI + Stage 1 + A2L/XDF)...');
    try {
      const created = await api.createDemoProject(true);
      await loadProjectFull(created.id, false);
      setActiveTab('mdi_desktop');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMsg(`Ошибка создания демо-проекта: ${msg}`);
      setUiError(`Не удалось создать демо-проект (${API_BASE}): ${msg}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleOpenFirmwareFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setIsBusy(true);
    setStatusMsg(`Чтение, автоопределение ЭБУ и сканирование карт: ${f.name}...`);
    try {
      const created = await api.uploadProject(f, f.name.replace(/\.[^.]+$/, ''), true);
      await loadProjectFull(created.id, false);
    } catch (err: unknown) {
      setStatusMsg(`Ошибка открытия файла: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleDeleteCurrentProject = async () => {
    if (!activeProject) return;
    if (!window.confirm(`Удалить проект «${activeProject.name}» из рабочей области?`)) return;
    setIsBusy(true);
    try {
      await api.deleteProject(activeProject.id);
      const remaining = await api.listProjects();
      setProjects(remaining);
      if (remaining.length > 0) {
        await loadProjectFull(remaining[0].id, false);
      } else {
        setActiveProject(null);
        setMaps([]);
        setChecksums([]);
        setDiffs([]);
        setSelectedMapId(null);
        setStatusMsg('Проект удалён');
      }
    } catch (err: unknown) {
      setStatusMsg(`Ошибка удаления: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleRunSmartScanner = async () => {
    if (!activeProject) return;
    setIsBusy(true);
    setStatusMsg('Запущен Smart Map Scanner (поиск осей, безосевых 3D-поверхностей и кодовых банков)...');
    try {
      const updatedMaps = await api.scanMaps(activeProject.id, viewByteOrder, true);
      setMaps(updatedMaps);
      await loadProjectFull(activeProject.id, true);
      setStatusMsg(`Автопоиск завершён: найдено и привязано ${updatedMaps.length} калибровочных карт`);
    } catch (err: unknown) {
      setStatusMsg(`Ошибка сканера: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleSelectMap = (m: MapDefinition, switchToMapTab = false) => {
    setSelectedMapId(m.id);
    setCursorAddress(m.address);
    if (activeTab === 'mdi_desktop') {
      openMapInMdiRef.current?.(m);
    } else if (switchToMapTab) {
      setActiveTab('map_editor');
    }
  };

  const handleUndo = useCallback(async () => {
    if (!activeProject || !activeProject.can_undo) return;
    try {
      await api.undo(activeProject.id);
      await refreshAfterMutation(activeProject.id);
      setStatusMsg('Отменено последнее изменение (Undo)');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    }
  }, [activeProject, refreshAfterMutation]);

  const handleRedo = useCallback(async () => {
    if (!activeProject || !activeProject.can_redo) return;
    try {
      await api.redo(activeProject.id);
      await refreshAfterMutation(activeProject.id);
      setStatusMsg('Возвращено отменённое изменение (Redo)');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    }
  }, [activeProject, refreshAfterMutation]);

  useEffect(() => {
    const onGlobalKey = (ev: KeyboardEvent) => {
      const tag = (ev.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z' && !ev.shiftKey) {
        ev.preventDefault();
        void handleUndo();
      } else if (
        (ev.ctrlKey || ev.metaKey) &&
        (ev.key.toLowerCase() === 'y' || (ev.shiftKey && ev.key.toLowerCase() === 'z'))
      ) {
        ev.preventDefault();
        void handleRedo();
      } else if ((ev.ctrlKey || ev.metaKey) && ev.altKey && ev.shiftKey && ev.key.toLowerCase() === 'p') {
        if (activeProject && !isBusy) {
          ev.preventDefault();
          void handleRunSmartScanner();
        }
      } else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'f') {
        if (activeProject) {
          ev.preventDefault();
          setSearchModalOpen(true);
        }
      } else if (ev.altKey && ev.key === 'Enter') {
        const currentMap = maps.find((m) => m.id === selectedMapId) ?? null;
        if (activeProject && currentMap) {
          ev.preventDefault();
          setEditingMapDef(currentMap);
        }
      } else if ((ev.ctrlKey || ev.metaKey) && ev.altKey && !ev.shiftKey && (ev.key.toLowerCase() === 'p' || ev.key.toLowerCase() === 'з')) {
        if (activeProject) {
          ev.preventDefault();
          setProModalOpen(true);
        }
      } else if (ev.key === 'F8') {
        if (activeProject) {
          ev.preventDefault();
          setScriptsModalOpen(true);
        }
      } else if (((ev.ctrlKey || ev.metaKey) && (ev.key.toLowerCase() === 'b' || ev.key.toLowerCase() === 'и')) || ev.key === 'F9') {
        ev.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener('keydown', onGlobalKey);
    return () => window.removeEventListener('keydown', onGlobalKey);
  }, [activeProject, maps, selectedMapId, handleUndo, handleRedo, toggleSidebar]);

  const selectedMap = useMemo(
    () => maps.find((m) => m.id === selectedMapId) ?? null,
    [maps, selectedMapId]
  );

  const modifiedMapIds = useMemo(() => {
    const out = new Set<string>();
    if (!diffs.length || !maps.length) return out;
    for (const m of maps) {
      const mEnd = m.address + m.rows * m.cols * (m.data_type === 'u8' || m.data_type === 'i8' ? 1 : m.data_type === 'u16' || m.data_type === 'i16' ? 2 : 4);
      if (diffs.some((d) => d.end > m.address && d.start < mEnd)) {
        out.add(m.id);
      }
    }
    return out;
  }, [diffs, maps]);

  const potentialMaps = useMemo(() => maps.filter((m) => m.source === 'scanner'), [maps]);
  const groupedMaps = useMemo(() => {
    const q = mapSearch.trim().toLowerCase();
    const groups: Record<string, MapDefinition[]> = {};
    for (const m of maps) {
      if (m.source === 'scanner') continue;
      if (dimFilter !== 'all' && m.dimensions !== dimFilter) continue;
      if (
        q &&
        !m.name.toLowerCase().includes(q) &&
        !m.category.toLowerCase().includes(q) &&
        !m.address.toString(16).toLowerCase().includes(q.replace(/^0x/, ''))
      ) {
        continue;
      }
      if (!groups[m.category]) groups[m.category] = [];
      groups[m.category].push(m);
    }
    return groups;
  }, [maps, mapSearch, dimFilter]);

  const filteredPotentialMaps = useMemo(() => {
    const q = mapSearch.trim().toLowerCase();
    return potentialMaps.filter((m) => {
      if (dimFilter !== 'all' && m.dimensions !== dimFilter) return false;
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        m.address.toString(16).toLowerCase().includes(q.replace(/^0x/, ''))
      );
    });
  }, [potentialMaps, mapSearch, dimFilter]);

  const checksumsValid = useMemo(() => {
    if (checksums.length === 0) return true;
    return checksums.every((c) => c.valid);
  }, [checksums]);

  const activeVersionObj = activeProject?.versions.find(
    (v) => v.id === activeProject.active_version_id
  );

  const handleGlobalDrop = async (ev: React.DragEvent<HTMLDivElement>) => {
    ev.preventDefault();
    setGlobalDragActive(false);
    const f = ev.dataTransfer.files?.[0];
    if (!f) return;
    const ext = f.name.toLowerCase().split('.').pop() || '';
    if (ext === 'winolsskript' && activeProject) {
      setDroppedScriptFile(f);
      setScriptsModalOpen(true);
      setStatusMsg(`Загружен скрипт «${f.name}» в библиотеку WinOLS Scripts.`);
      return;
    }
    const mapPackExts = new Set(['kp', 'csv', 'a2l', 'dam', 'damos', 'dcm', 'xdf', 'xml', 'json']);
    if (mapPackExts.has(ext) && activeProject) {
      setDroppedDefsFile(f);
      setDefsModalOpen(true);
      setStatusMsg(`Загружен Map Pack «${f.name}» — подтвердите параметры импорта.`);
      return;
    }
    setIsBusy(true);
    setStatusMsg(`Открытие перетащенного файла прошивки: ${f.name}...`);
    try {
      const created = await api.uploadProject(f, f.name.replace(/\.[^.]+$/, ''), true);
      await loadProjectFull(created.id, false);
    } catch (err: unknown) {
      setStatusMsg(`Ошибка открытия файла: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div
      className="app-shell"
      onDragOver={(ev) => {
        if (ev.dataTransfer.types.includes('Files')) {
          ev.preventDefault();
          if (!globalDragActive) setGlobalDragActive(true);
        }
      }}
      onDragLeave={(ev) => {
        if (ev.currentTarget === ev.target) setGlobalDragActive(false);
      }}
      onDrop={(ev) => void handleGlobalDrop(ev)}
    >
      {globalDragActive && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9998,
            background: 'rgba(15, 23, 42, 0.82)',
            border: '3px dashed #38bdf8',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: 'none',
            fontSize: 18,
            fontWeight: 700,
            color: '#e0f2fe',
          }}
        >
          Отпустите файл Map Pack (.kp / .csv / .a2l / .dam / .xdf) для импорта в проект или прошивку (.bin / .hex / .s19)
        </div>
      )}
      <input
        ref={fileUploadRef}
        type="file"
        accept=".bin,.ori,.mod,.hex,.ihx,.s19,.s28,.s37,.srec,.mot,.fls,.mpc"
        style={{ display: 'none' }}
        onChange={handleOpenFirmwareFile}
      />

      <header className="top-toolbar">
        <div className="brand-block">
          <button
            type="button"
            className={`btn sidebar-toggle-btn ${sidebarOpen ? 'active' : ''}`}
            onClick={toggleSidebar}
            title={sidebarOpen ? 'Скрыть левую панель карт (Ctrl+B / F9)' : 'Показать левую панель карт (Ctrl+B / F9)'}
          >
            {sidebarOpen ? '◧' : '☰'}
          </button>
          <div className="brand-logo">OLS</div>
          <div className="brand-title">OpenOLS</div>
        </div>

        <div className="toolbar-group">
          {projects.length > 0 && (
            <select
              className="select-ctrl"
              style={{ minWidth: 180, maxWidth: 260, fontWeight: 600 }}
              value={activeProject?.id || ''}
              onChange={(e) => void loadProjectFull(e.target.value, false)}
              title={activeProject?.name || 'Выбор проекта'}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({(p.ecu_info.file_size / 1024).toFixed(0)} KB)
                </option>
              ))}
            </select>
          )}

          <button
            className="btn btn-primary"
            disabled={isBusy}
            onClick={() => fileUploadRef.current?.click()}
            title="Открыть любую прошивку (.bin, Intel .hex, Motorola .s19)"
          >
            <FolderPlus size={13} /> Открыть
          </button>

          <button
            className="btn"
            disabled={isBusy}
            onClick={handleCreateDemo}
            title="Создать готовый демонстрационный проект Bosch EDC15C2 2.0 HDi (ORI + Stage 1 + A2L)"
          >
            <Sparkles size={13} /> Демо
          </button>

          {activeProject && (
            <button
              className="btn btn-danger"
              disabled={isBusy}
              onClick={handleDeleteCurrentProject}
              title="Удалить текущий проект"
            >
              <Trash2 size={13} />
            </button>
          )}
        </div>

        <div className="toolbar-group">
          <button
            className="btn"
            disabled={!activeProject?.can_undo || isBusy}
            onClick={() => void handleUndo()}
            title="Отменить правку в рабочей версии (Ctrl+Z)"
          >
            <Undo2 size={13} />
          </button>
          <button
            className="btn"
            disabled={!activeProject?.can_redo || isBusy}
            onClick={() => void handleRedo()}
            title="Повторить отменённую правку (Ctrl+Y)"
          >
            <Redo2 size={13} />
          </button>

          <button
            className="btn btn-primary"
            disabled={!activeProject || isBusy}
            onClick={() => setProModalOpen(true)}
            title="Таблица ошибок DTC OFF в 1 клик, Параллельные карты, Охотник %-карт без Damos, Защита NOREAD и справочник Funktionsrahmen"
          >
            <Wrench size={13} /> Pro / DTC
          </button>

          <button
            className="btn"
            disabled={!activeProject || isBusy}
            onClick={() => setSearchModalOpen(true)}
            title="Поиск ошибок DTC (P0400), одиночных лимитеров SVBL, HEX-масок и ASCII (Ctrl+F)"
          >
            <Search size={13} /> Поиск
          </button>

          <button
            className="btn"
            disabled={!activeProject || isBusy}
            onClick={() => setScriptsModalOpen(true)}
            title="Скрипты WinOLS (.winolsskript) — автоприменение DPF/EGR/Stage1 (горячая клавиша F8)"
          >
            📜 Скрипты
          </button>

          <button
            className="btn"
            disabled={!activeProject || isBusy}
            onClick={() => setDefsModalOpen(true)}
            title="Импорт и экспорт Map Pack (.KP / .CSV / .A2L / .DAM / .XDF)"
          >
            <FileSpreadsheet size={13} /> MapPack
          </button>

          <button
            className="btn"
            disabled={!activeProject || isBusy}
            onClick={handleRunSmartScanner}
            title="Эвристический автопоиск карт, датчиков, общих осей и дубликатов (Ctrl+Alt+Shift+P)"
          >
            <Radar size={13} /> {isBusy ? '...' : 'Скан карт'}
          </button>

          <button
            className="btn"
            disabled={!activeProject || !selectedMap}
            onClick={() => selectedMap && setEditingMapDef(selectedMap)}
            title="Свойства и настройка выбранной карты (WinOLS: Alt+Enter)"
          >
            ⚙ Свойства
          </button>

          <button
            className={`btn ${checksumsValid ? 'btn-success' : 'btn-warn'}`}
            disabled={!activeProject}
            onClick={() => setCsModalOpen(true)}
            title="Проверка и пересчёт контрольных сумм прошивки"
          >
            {checksumsValid ? <CheckCircle2 size={13} /> : <ShieldAlert size={13} />}
            {checksumsValid ? `КС (${checksums.length})` : 'КС!'}
          </button>

          <button
            className="btn btn-primary"
            disabled={!activeProject}
            onClick={() => setExportModalOpen(true)}
            title="Управление версиями и экспорт готового .BIN / .HEX / .S19"
          >
            <Download size={13} /> Экспорт
          </button>
        </div>
      </header>

      {uiError && (
        <div className="error-banner" style={{ borderRadius: 0, margin: 0 }}>
          {uiError}
        </div>
      )}

      <div className="main-body">
        {sidebarOpen && (
          <aside className="sidebar">
            {activeProject ? (
              <>
                <div className="sidebar-section" style={{ padding: '7px 10px' }}>
                  <div
                    className="section-label"
                    style={{ cursor: 'pointer', marginBottom: ecuInfoOpen ? 6 : 0 }}
                    onClick={() => setEcuInfoOpen((v) => !v)}
                    title="Свернуть/развернуть карточку ЭБУ"
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      {ecuInfoOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                      <Cpu size={11} />
                      ЭБУ ({(activeProject.ecu_info.file_size / 1024).toFixed(0)} KB)
                    </span>
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: '0 6px', fontSize: 10.5 }}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        toggleSidebar();
                      }}
                      title="Скрыть левую панель (Ctrl+B / F9)"
                    >
                      ◀ Скрыть
                    </button>
                  </div>
                  {ecuInfoOpen && (
                    <div className="ecu-badge-card">
                      <div className="ecu-kv">
                        <span>Бренд / ЭБУ:</span>
                        <span>{activeProject.ecu_info.ecu_family}</span>
                      </div>
                      {(activeProject.ecu_info.hw_number || activeProject.ecu_info.sw_number) && (
                        <div className="ecu-kv">
                          <span>HW / SW:</span>
                          <span>
                            {activeProject.ecu_info.hw_number || '—'} / {activeProject.ecu_info.sw_number || '—'}
                          </span>
                        </div>
                      )}
                      {activeProject.ecu_info.part_number && (
                        <div className="ecu-kv">
                          <span>OEM Номер:</span>
                          <span>{activeProject.ecu_info.part_number}</span>
                        </div>
                      )}
                      <div className="ecu-kv">
                        <span>Архитектура:</span>
                        <span>
                          {activeProject.ecu_info.detected_mcu_hint
                            ? `${activeProject.ecu_info.detected_mcu_hint} (${activeProject.ecu_info.suggested_byte_order.toUpperCase()})`
                            : activeProject.ecu_info.suggested_byte_order.toUpperCase()}
                        </span>
                      </div>
                    </div>
                  )}
                </div>

              <div className="sidebar-section">
                <div className="section-label">
                  <span>
                    <Layers size={11} style={{ marginRight: 4, verticalAlign: 'middle' }} />
                    Активная версия прошивки
                  </span>
                  <button
                    className="btn"
                    style={{ padding: '1px 6px', fontSize: 10.5 }}
                    onClick={() => setExportModalOpen(true)}
                  >
                    + Версия
                  </button>
                </div>
                <select
                  className="select-ctrl"
                  style={{ width: '100%', fontWeight: 600 }}
                  value={activeProject.active_version_id}
                  onChange={async (e) => {
                    await api.switchVersion(activeProject.id, e.target.value);
                    await loadProjectFull(activeProject.id, true);
                  }}
                >
                  {activeProject.versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} {v.id !== 'ori' ? `(Δ ${v.modified_bytes_count} B)` : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sidebar-section" style={{ paddingBottom: 8 }}>
                <div className="section-label">
                  <span>Калибровочные карты ({maps.length})</span>
                </div>
                <input
                  className="input-ctrl"
                  style={{ width: '100%' }}
                  placeholder="Поиск по названию, адресу, папке..."
                  value={mapSearch}
                  onChange={(e) => setMapSearch(e.target.value)}
                />
                <div style={{ display: 'flex', gap: 4, marginTop: 6 }}>
                  {(
                    [
                      ['all', 'Все'],
                      [3, '3D (_map)'],
                      [2, '2D (_cur)'],
                      [1, '1D (_C)'],
                    ] as ['all' | 3 | 2 | 1, string][]
                  ).map(([d, lbl]) => (
                    <button
                      key={String(d)}
                      type="button"
                      className={`mdi-tiny-btn ${dimFilter === d ? 'active' : ''}`}
                      style={{ flex: 1 }}
                      onClick={() => setDimFilter(d)}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="map-tree">
                {/* WinOLS Explorer: Hexdump Windows per Firmware Version */}
                <div className="cat-group">
                  <div
                    className="cat-header"
                    onClick={() =>
                      setCollapsedCats((prev) => ({ ...prev, __hexdumps: !prev.__hexdumps }))
                    }
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: 5, color: '#fde047' }}>
                      {collapsedCats.__hexdumps ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                      📁 Hexdump (Окна прошивок)
                    </span>
                    <span className="map-meta-tag">{activeProject.versions.length}</span>
                  </div>
                  {!collapsedCats.__hexdumps &&
                    activeProject.versions.map((ver) => (
                      <div
                        key={ver.id}
                        className="map-item"
                        onClick={() => {
                          setActiveTab('mdi_desktop');
                          setTimeout(() => {
                            openHexInMdiRef.current?.(
                              activeProject.id,
                              ver.id,
                              `${ver.name}: Hexdump`
                            );
                          }, 20);
                        }}
                        title="Клик — открыть дамп этой версии в отдельном окне MDI"
                      >
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            color: '#a7f3d0',
                          }}
                        >
                          00000 • {ver.name}
                        </span>
                        <span className="map-meta-tag">Hexdump</span>
                      </div>
                    ))}
                </div>

                {/* My maps (A2L / Damos / XDF / Manual) */}
                {Object.entries(groupedMaps).map(([cat, list]) => {
                  const collapsed = !!collapsedCats[cat];
                  const modInCat = list.filter((m) => modifiedMapIds.has(m.id)).length;
                  return (
                    <div key={cat} className="cat-group">
                      <div
                        className="cat-header"
                        onClick={() => setCollapsedCats((prev) => ({ ...prev, [cat]: !collapsed }))}
                      >
                        <span style={{ display: 'flex', alignItems: 'center', gap: 5, color: modInCat > 0 ? '#f8fafc' : undefined }}>
                          {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                          📁 {cat}
                        </span>
                        <span className="map-meta-tag">
                          {modInCat > 0 ? `Δ${modInCat} / ` : ''}
                          {list.length}
                        </span>
                      </div>
                      {!collapsed &&
                        list.map((m) => {
                          const isModMap = modifiedMapIds.has(m.id);
                          return (
                            <div
                              key={m.id}
                              className={`map-item ${selectedMapId === m.id ? 'selected' : ''}`}
                              style={isModMap ? { color: '#fef08a', fontWeight: 600 } : undefined}
                              title={`Адрес: 0x${m.address.toString(16).toUpperCase()} | Имя: ${m.name}${m.signature_id ? ` | Id: ${m.signature_id}` : ''} | Размер: ${m.cols}×${m.rows}${m.unit ? ` (${m.unit})` : ''}${isModMap ? ' | ИЗМЕНЕНА vs ORI' : ''}`}
                              onClick={() => handleSelectMap(m, true)}
                              onDoubleClick={() => setEditingMapDef(m)}
                            >
                              <span
                                style={{
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {isModMap && <span style={{ color: '#fbbf24', marginRight: 4 }}>●</span>}
                                <code style={{ color: isModMap ? '#fde047' : '#6ee7b7', fontSize: 10.5, marginRight: 5 }}>
                                  {m.address.toString(16).toUpperCase().padStart(5, '0')}
                                </code>
                                {m.name}
                              </span>
                              <span className="map-meta-tag">
                                {m.duplicate_addresses.length > 0 ? `∥${m.duplicate_addresses.length + 1} ` : ''}
                                {m.cols}×{m.rows}
                              </span>
                            </div>
                          );
                        })}
                    </div>
                  );
                })}

                {/* Potential maps (Auto-discovered by Smart Scanner) */}
                {filteredPotentialMaps.length > 0 && (
                  <div className="cat-group">
                    <div
                      className="cat-header"
                      onClick={() =>
                        setCollapsedCats((prev) => ({ ...prev, __potential: !prev.__potential }))
                      }
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: 5, color: '#86efac' }}>
                        {collapsedCats.__potential ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                        📁 Potential maps ({filteredPotentialMaps.length})
                      </span>
                      <span className="map-meta-tag">{filteredPotentialMaps.length}</span>
                    </div>
                    {!collapsedCats.__potential &&
                      filteredPotentialMaps.map((m) => (
                        <div
                          key={m.id}
                          className={`map-item ${selectedMapId === m.id ? 'selected' : ''}`}
                          onClick={() => handleSelectMap(m, true)}
                          onDoubleClick={() => setEditingMapDef(m)}
                        >
                          <span
                            style={{
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            <code style={{ color: '#86efac', fontSize: 10.5, marginRight: 5 }}>
                              {m.address.toString(16).toUpperCase().padStart(5, '0')}
                            </code>
                            {m.name}
                          </span>
                          <span className="map-meta-tag">
                            {m.cols}×{m.rows}
                          </span>
                        </div>
                      ))}
                  </div>
                )}
                {maps.length === 0 && (
                  <div
                    style={{
                      padding: 14,
                      color: 'var(--text-muted)',
                      textAlign: 'center',
                      lineHeight: 1.5,
                    }}
                  >
                    В проекте пока нет описаний карт. Нажмите <strong>«A2L / Damos / XDF»</strong> для
                    импорта дамоса или <strong>«Автопоиск карт»</strong> для сканирования прошивки.
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="empty-sidebar-hint">
              Откройте файл прошивки ЭБУ или нажмите <strong>«Демо»</strong> для запуска
              готового стенда с калибровками и Stage 1.
            </div>
          )}
          </aside>
        )}

        <main className="workspace-area">
          <div className="mode-tabs-bar">
            <div className="mode-tabs">
              {!sidebarOpen && (
                <button
                  type="button"
                  className="mode-tab"
                  onClick={toggleSidebar}
                  title="Показать левую панель версий и карт (Ctrl+B / F9)"
                  style={{ color: '#38bdf8', fontWeight: 600 }}
                >
                  ▶ Панель
                </button>
              )}
              <button
                className={`mode-tab ${activeTab === 'mdi_desktop' ? 'active' : ''}`}
                onClick={() => setActiveTab('mdi_desktop')}
                title="Оконный стол WinOLS (MDI Окна)"
              >
                <LayoutGrid size={13} /> MDI Окна
              </button>
              <button
                className={`mode-tab ${activeTab === 'map_editor' ? 'active' : ''}`}
                onClick={() => setActiveTab('map_editor')}
                title="Развёрнутая карта + 3D поверхность"
              >
                <Box size={13} /> Карта
              </button>
              <button
                className={`mode-tab ${activeTab === 'dual_compare' ? 'active' : ''}`}
                onClick={() => setActiveTab('dual_compare')}
                title="Сравнение двух прошивок A ‖ B"
              >
                <Columns2 size={13} /> Сравнение A‖B
              </button>
              <button
                className={`mode-tab ${activeTab === 'scope_2d' ? 'active' : ''}`}
                onClick={() => setActiveTab('scope_2d')}
                title="2D Осциллограмма"
              >
                <Activity size={13} /> 2D График
              </button>
              <button
                className={`mode-tab ${activeTab === 'hex' ? 'active' : ''}`}
                onClick={() => setActiveTab('hex')}
                title="Hex / Дамп"
              >
                <Binary size={13} /> Hex-дамп
              </button>
            </div>

            {activeProject && (
              <div className="toolbar-group">
                {(activeTab === 'hex' || activeTab === 'scope_2d' || activeTab === 'dual_compare') && (
                  <>
                    <select
                      className="select-ctrl"
                      value={viewDataType}
                      onChange={(e) => setViewDataType(e.target.value as DataType)}
                      title="Разрядность чтения дампа"
                    >
                      <option value="u8">8-bit (u8)</option>
                      <option value="i8">8-bit Signed (i8)</option>
                      <option value="u16">16-bit (u16)</option>
                      <option value="i16">16-bit Signed (i16)</option>
                      <option value="u32">32-bit (u32)</option>
                      <option value="i32">32-bit Signed (i32)</option>
                      <option value="f32">Float32</option>
                    </select>
                    <button
                      className="btn-mini active"
                      onClick={() => setViewByteOrder((b) => (b === 'lohi' ? 'hilo' : 'lohi'))}
                      title="Переключить порядок байт Little-Endian / Big-Endian"
                    >
                      {viewByteOrder === 'lohi' ? 'LoHi (LE)' : 'HiLo (BE)'}
                    </button>
                  </>
                )}
                <div
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: 11.5,
                    color: 'var(--text-muted)',
                    marginLeft: 6,
                  }}
                >
                  Курсор:{' '}
                  <strong style={{ color: '#38bdf8' }}>
                    0x{cursorAddress.toString(16).toUpperCase().padStart(6, '0')}
                  </strong>
                  {' · '}Отличий ORI/MOD: <strong style={{ color: '#fbbf24' }}>{diffs.length} зон</strong>
                </div>
              </div>
            )}
          </div>

          <WorkspaceErrorBoundary>
          {!activeProject ? (
            <div className="empty-workspace-card">
              <h2>Добро пожаловать в OpenOLS Studio</h2>
              <p>
                Универсальная среда калибровки и чип-тюнинга прошивок ЭБУ (Raw BIN, Intel HEX, Motorola
                S19, импорт ASAM A2L / Damos / TunerPro XDF, Smart Map Scanner и пересчёт контрольных сумм).
              </p>
              <div className="toolbar-group" style={{ justifyContent: 'center', marginTop: 14 }}>
                <button
                  className="btn btn-primary"
                  disabled={isBusy}
                  onClick={() => fileUploadRef.current?.click()}
                >
                  <FolderPlus size={15} /> Открыть файл прошивки (.bin / .hex / .s19)
                </button>
                <button className="btn btn-success" disabled={isBusy} onClick={handleCreateDemo}>
                  <Sparkles size={15} /> Запустить стенд Bosch EDC15C2 2.0 HDi
                </button>
              </div>
            </div>
          ) : activeTab === 'mdi_desktop' ? (
            <MdiDesktopWorkspace
              activeProject={activeProject}
              allProjects={projects}
              maps={maps}
              selectedMapId={selectedMapId}
              cursorAddress={cursorAddress}
              onChangeCursor={setCursorAddress}
              dataType={viewDataType}
              byteOrder={viewByteOrder}
              onChangeDataType={setViewDataType}
              onChangeByteOrder={setViewByteOrder}
              onOpenMapInMdiRef={openMapInMdiRef}
              onOpenHexInMdiRef={openHexInMdiRef}
              onEditMapProperties={(m) => setEditingMapDef(m)}
              onCreatedMap={async (created) => {
                await loadProjectFull(activeProject.id, false);
                setSelectedMapId(created.id);
                setEditingMapDef(created);
              }}
              onMutated={() => refreshAfterMutation(activeProject.id)}
              onReloadProject={() => loadProjectFull(activeProject.id, true)}
              refreshTrigger={refreshTrigger}
            />
          ) : activeTab === 'map_editor' ? (
            selectedMap ? (
              <MapEditorWorkspace
                projectId={activeProject.id}
                activeVersionId={activeProject.active_version_id}
                mapDef={selectedMap}
                onJumpToHexAddress={(addr) => {
                  setCursorAddress(addr);
                  setActiveTab('hex');
                }}
                onEditProperties={(m) => setEditingMapDef(m)}
                onMutated={() => void refreshAfterMutation(activeProject.id)}
                refreshTrigger={refreshTrigger}
              />
            ) : (
              <div className="empty-workspace-card">
                <p>
                  Выберите карту в дереве слева, запустите <strong>Автопоиск карт</strong> или выделите
                  область в <strong>Hex-дампе</strong> и нажмите клавишу <strong>K</strong>.
                </p>
              </div>
            )
          ) : activeTab === 'dual_compare' ? (
            <DualCompareWorkspace
              activeProject={activeProject}
              allProjects={projects}
              currentOffset={cursorAddress}
              onChangeOffset={setCursorAddress}
              dataType={viewDataType}
              byteOrder={viewByteOrder}
              maps={maps}
              onSelectMap={(m) => handleSelectMap(m, true)}
              onCreatedMap={async (created) => {
                await loadProjectFull(activeProject.id, false);
                handleSelectMap(created, true);
              }}
              onMutated={() => refreshAfterMutation(activeProject.id)}
              onReloadProject={() => loadProjectFull(activeProject.id, true)}
              refreshTrigger={refreshTrigger}
            />
          ) : activeTab === 'scope_2d' ? (
            <Oscilloscope2D
              projectId={activeProject.id}
              activeVersionId={activeProject.active_version_id}
              totalSize={activeProject.ecu_info.file_size}
              currentOffset={cursorAddress}
              onChangeOffset={setCursorAddress}
              dataType={viewDataType}
              byteOrder={viewByteOrder}
              maps={maps}
              diffs={diffs}
              onSelectMap={(m) => handleSelectMap(m, true)}
              refreshTrigger={refreshTrigger}
            />
          ) : (
            <HexViewer
              projectId={activeProject.id}
              activeVersionId={activeProject.active_version_id}
              totalSize={activeProject.ecu_info.file_size}
              currentOffset={cursorAddress}
              onChangeOffset={setCursorAddress}
              dataType={viewDataType}
              byteOrder={viewByteOrder}
              maps={maps}
              diffs={diffs}
              onSelectMap={(m) => handleSelectMap(m, true)}
              onCreatedMap={async (created) => {
                await loadProjectFull(activeProject.id, false);
                handleSelectMap(created, true);
              }}
              onBinaryMutated={() => void refreshAfterMutation(activeProject.id)}
              refreshTrigger={refreshTrigger}
            />
          )}
          </WorkspaceErrorBoundary>
        </main>
      </div>

      <footer className="status-bar">
        <div className="status-group">
          <span>{statusMsg}</span>
        </div>
        {activeProject && (
          <div className="status-group">
            <span>
              Файл: <strong style={{ color: '#cbd5e1' }}>{activeProject.original_filename}</strong>
            </span>
            <span>
              Версия: <strong style={{ color: '#7dd3fc' }}>{activeVersionObj?.name}</strong>
            </span>
            <span>
              Изменено байт:{' '}
              <strong style={{ color: '#fbbf24' }}>{activeVersionObj?.modified_bytes_count || 0}</strong>
            </span>
            <span>
              SHA-256: <code style={{ color: '#94a3b8' }}>{activeVersionObj?.sha256}</code>
            </span>
          </div>
        )}
      </footer>

      {editingMapDef && activeProject && (
        <MapPropertiesModal
          projectId={activeProject.id}
          mapDef={editingMapDef}
          cursorAddress={cursorAddress}
          allMaps={maps}
          onSaved={async (updated) => {
            await loadProjectFull(activeProject.id, true);
            setSelectedMapId(updated.id);
            setEditingMapDef((prev) => (prev && prev.id === updated.id ? updated : prev));
          }}
          onDeleted={async () => {
            await loadProjectFull(activeProject.id, false);
          }}
          onClose={() => setEditingMapDef(null)}
        />
      )}

      {scriptsModalOpen && activeProject && (
        <ScriptsModal
          project={activeProject}
          initialImportFile={droppedScriptFile}
          onExecuted={() => loadProjectFull(activeProject.id, true)}
          onClose={() => {
            setScriptsModalOpen(false);
            setDroppedScriptFile(null);
          }}
        />
      )}

      {defsModalOpen && activeProject && (
        <DefinitionsModal
          projectId={activeProject.id}
          samplesDir={samplesDir}
          initialFile={droppedDefsFile}
          selectedMapId={selectedMapId}
          onImported={() => void loadProjectFull(activeProject.id, true)}
          onClose={() => {
            setDefsModalOpen(false);
            setDroppedDefsFile(null);
          }}
        />
      )}

      {csModalOpen && activeProject && (
        <ChecksumModal
          projectId={activeProject.id}
          activeVersionId={activeProject.active_version_id}
          results={checksums}
          onUpdated={async (nextCs) => {
            setChecksums(nextCs);
            await refreshAfterMutation(activeProject.id);
          }}
          onClose={() => setCsModalOpen(false)}
        />
      )}

      {exportModalOpen && activeProject && (
        <ExportAndVersionsModal
          project={activeProject}
          onChanged={() => loadProjectFull(activeProject.id, true)}
          onClose={() => setExportModalOpen(false)}
        />
      )}

      {searchModalOpen && activeProject && (
        <SearchModal
          projectId={activeProject.id}
          defaultDataType={viewDataType}
          defaultByteOrder={viewByteOrder}
          maps={maps}
          onJumpTo={(addr, tab) => {
            setCursorAddress(addr);
            setActiveTab(tab);
          }}
          onOpenMap={(m) => handleSelectMap(m, true)}
          onClose={() => setSearchModalOpen(false)}
        />
      )}

      {proModalOpen && activeProject && (
        <ProEngineeringModal
          project={activeProject}
          allProjects={projects}
          maps={maps}
          selectedMapId={selectedMapId}
          onJumpToAddress={(addr) => {
            setCursorAddress(addr);
            setActiveTab('hex');
          }}
          onSelectOrOpenMap={(m) => handleSelectMap(m, true)}
          onProjectMutated={() => refreshAfterMutation(activeProject.id)}
          onReloadFull={() => loadProjectFull(activeProject.id, true)}
          onClose={() => setProModalOpen(false)}
        />
      )}
    </div>
  );
};
