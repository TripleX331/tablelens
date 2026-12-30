import { create } from 'zustand';
import type {
  ColumnMeta, Dataset, ExportRecord, PipelineRecipe, PipelineStep, QuickFilter,
  SavedWorkspace, SectionId, SortState, Toast, ToastKind,
} from '../types';
import { compileEffectiveSql } from '../lib/pipeline';
import { newId } from '../lib/id';

const WORKSPACES_KEY = 'tablelens.workspaces.v1';
const RECIPES_KEY = 'tablelens.recipes.v1';
const MAX_HISTORY = 60;
const MAX_PERSISTED_REJECTED = 20;

export interface ResultState {
  sql: string;
  columns: ColumnMeta[];
  rowCount: number;
  elapsedMs: number;
  loading: boolean;
  error: string | null;
  version: number;
}

export type EngineStatus = 'idle' | 'booting' | 'ready' | 'error';

export interface AppState {
  engineStatus: EngineStatus;
  engineError: string | null;
  engineVersion: string;
  engineOpfs: boolean;
  dataset: Dataset | null;
  activeSection: SectionId;
  pipelineSteps: PipelineStep[];
  pastSteps: PipelineStep[][];
  futureSteps: PipelineStep[][];
  quickFilters: QuickFilter[];
  sort: SortState | null;
  customSql: string | null;
  columnWidths: Record<string, number>;
  frozenColumns: string[];
  result: ResultState;
  queryNonce: number;
  recipes: PipelineRecipe[];
  workspaces: SavedWorkspace[];
  currentWorkspaceId: string | null;
  lastSavedAt: number | null;
  exportHistory: ExportRecord[];
  toasts: Toast[];
  importOpen: boolean;

  // engine lifecycle
  setEngineStatus: (status: EngineStatus, error?: string | null) => void;
  setEngineReady: (info: { version: string; opfs: boolean }) => void;

  // navigation & import overlay
  setActiveSection: (section: SectionId) => void;
  openImport: () => void;
  closeImport: () => void;

  // dataset / workspace lifecycle
  hydrateLocalState: () => void;
  registerDataset: (dataset: Dataset) => void;
  persistCurrentWorkspace: () => void;
  restoreWorkspace: (id: string) => boolean;
  removeWorkspace: (id: string) => void;
  newAnalysis: () => void;
  goHome: () => void;

  // pipeline
  setPipelineSteps: (steps: PipelineStep[], recordHistory?: boolean) => void;
  pushPipelineStep: (step: PipelineStep) => void;
  updatePipelineStep: (id: string, patch: Partial<PipelineStep>, recordHistory?: boolean) => void;
  removePipelineStep: (id: string) => void;
  movePipelineStep: (id: string, direction: 'up' | 'down') => void;
  togglePipelineStep: (id: string) => void;
  clearPipeline: () => void;
  undoPipeline: () => void;
  redoPipeline: () => void;

  // recipes
  saveRecipe: (name: string) => void;
  applyRecipe: (id: string) => void;
  deleteRecipe: (id: string) => void;

  // view state
  addQuickFilter: (filter: QuickFilter) => void;
  removeQuickFilter: (id: string) => void;
  clearQuickFilters: () => void;
  setSort: (sort: SortState | null) => void;
  toggleSort: (column: string) => void;
  setCustomSql: (sql: string) => void;
  clearCustomSql: () => void;
  setColumnWidth: (column: string, width: number) => void;
  resetColumnWidths: () => void;
  toggleFrozenColumn: (column: string) => void;
  setFrozenColumns: (columns: string[]) => void;

  // result coordination
  beginQuery: (sql: string) => number;
  completeQuery: (version: number, data: { columns: ColumnMeta[]; rowCount: number; elapsedMs: number }) => void;
  failQuery: (version: number, error: string) => void;
  bumpQueryNonce: () => void;

  // export + toasts
  addExportRecord: (record: ExportRecord) => void;
  clearExportHistory: () => void;
  pushToast: (kind: ToastKind, title: string, message?: string) => string;
  dismissToast: (id: string) => void;
  dismissToastsByKind: (kind: ToastKind) => void;
}

const initialResult: ResultState = {
  sql: '', columns: [], rowCount: 0, elapsedMs: 0, loading: false, error: null, version: 0,
};

function cloneSteps(steps: PipelineStep[]): PipelineStep[] {
  return JSON.parse(JSON.stringify(steps)) as PipelineStep[];
}

function sanitizeStepsForStorage(steps: PipelineStep[]): PipelineStep[] {
  return cloneSteps(steps);
}

function readJson<T>(key: string, fallback: T): T {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function normalizePersistedWorkspaces(value: unknown): SavedWorkspace[] {
  if (!Array.isArray(value)) return [];
  return value.filter((w): w is SavedWorkspace => {
    return Boolean(w && typeof w === 'object' && typeof (w as SavedWorkspace).id === 'string'
      && (w as SavedWorkspace).dataset && typeof (w as SavedWorkspace).dataset.rawTable === 'string');
  });
}

function normalizeRecipes(value: unknown): PipelineRecipe[] {
  if (!Array.isArray(value)) return [];
  return value.filter((r): r is PipelineRecipe => Boolean(r && typeof r === 'object' && typeof (r as PipelineRecipe).id === 'string' && Array.isArray((r as PipelineRecipe).steps)));
}

function snapshotDataset(dataset: Dataset): Dataset {
  return {
    ...dataset,
    rejectedRows: dataset.rejectedRows.slice(0, MAX_PERSISTED_REJECTED),
    warnings: [...dataset.warnings],
    files: dataset.files.map((f) => ({ ...f })),
    columns: dataset.columns.map((c) => ({ ...c })),
  };
}

function buildWorkspace(state: AppState, now: number): SavedWorkspace | null {
  if (!state.dataset) return null;
  return {
    id: state.dataset.id,
    name: state.dataset.name,
    dataset: snapshotDataset(state.dataset),
    steps: sanitizeStepsForStorage(state.pipelineSteps),
    quickFilters: state.quickFilters.map((f) => ({ ...f })),
    sort: state.sort ? { ...state.sort } : null,
    activeSection: state.activeSection,
    columnWidths: { ...state.columnWidths },
    frozenColumns: [...state.frozenColumns],
    createdAt: state.dataset.createdAt,
    updatedAt: now,
    persistent: Boolean(state.dataset.persisted),
  };
}

function stepsEqual(a: PipelineStep[], b: PipelineStep[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export const useAppStore = create<AppState>()((set, get) => ({
  engineStatus: 'idle',
  engineError: null,
  engineVersion: '',
  engineOpfs: false,
  dataset: null,
  activeSection: 'preview',
  pipelineSteps: [],
  pastSteps: [],
  futureSteps: [],
  quickFilters: [],
  sort: null,
  customSql: null,
  columnWidths: {},
  frozenColumns: [],
  result: initialResult,
  queryNonce: 0,
  recipes: [],
  workspaces: [],
  currentWorkspaceId: null,
  lastSavedAt: null,
  exportHistory: [],
  toasts: [],
  importOpen: false,

  setEngineStatus: (status, error = null) => set({ engineStatus: status, engineError: error }),
  setEngineReady: ({ version, opfs }) => set({ engineStatus: 'ready', engineError: null, engineVersion: version, engineOpfs: opfs }),

  setActiveSection: (section) => set({ activeSection: section }),
  openImport: () => set({ importOpen: true }),
  closeImport: () => set({ importOpen: false }),

  hydrateLocalState: () => {
    const workspaces = normalizePersistedWorkspaces(readJson<unknown>(WORKSPACES_KEY, []));
    const recipes = normalizeRecipes(readJson<unknown>(RECIPES_KEY, []));
    set({ workspaces, recipes });
  },

  registerDataset: (dataset) => {
    const now = Date.now();
    set((state) => {
      const workspace: SavedWorkspace = {
        id: dataset.id,
        name: dataset.name,
        dataset: snapshotDataset(dataset),
        steps: [],
        quickFilters: [],
        sort: null,
        activeSection: 'preview',
        columnWidths: {},
        frozenColumns: [],
        createdAt: dataset.createdAt || now,
        updatedAt: now,
        persistent: Boolean(dataset.persisted),
      };
      const workspaces = [workspace, ...state.workspaces.filter((w) => w.id !== dataset.id)];
      writeJson(WORKSPACES_KEY, workspaces);
      return {
        dataset: { ...dataset, sourceKind: dataset.sourceKind ?? 'file' },
        activeSection: 'preview',
        pipelineSteps: [],
        pastSteps: [],
        futureSteps: [],
        quickFilters: [],
        sort: null,
        customSql: null,
        columnWidths: {},
        frozenColumns: [],
        result: initialResult,
        workspaces,
        currentWorkspaceId: dataset.id,
        lastSavedAt: now,
        exportHistory: [],
      };
    });
  },

  persistCurrentWorkspace: () => {
    const state = get();
    if (!state.dataset) return;
    const now = Date.now();
    const workspace = buildWorkspace(state, now);
    if (!workspace) return;
    const workspaces = [workspace, ...state.workspaces.filter((w) => w.id !== workspace.id)];
    const saved = writeJson(WORKSPACES_KEY, workspaces);
    set({ workspaces, currentWorkspaceId: workspace.id, lastSavedAt: saved ? now : state.lastSavedAt });
  },

  restoreWorkspace: (id) => {
    const state = get();
    const ws = state.workspaces.find((w) => w.id === id);
    if (!ws) return false;
    const steps = cloneSteps(ws.steps ?? []);
    const dataset: Dataset = {
      ...snapshotDataset(ws.dataset),
      sourceKind: 'workspace',
      persisted: ws.persistent,
    };
    set({
      dataset,
      activeSection: ws.activeSection ?? 'preview',
      pipelineSteps: steps,
      pastSteps: [],
      futureSteps: [],
      quickFilters: (ws.quickFilters ?? []).map((f) => ({ ...f })),
      sort: ws.sort ? { ...ws.sort } : null,
      customSql: null,
      columnWidths: { ...(ws.columnWidths ?? {}) },
      frozenColumns: [...(ws.frozenColumns ?? [])],
      result: initialResult,
      currentWorkspaceId: ws.id,
      lastSavedAt: ws.updatedAt ?? null,
      exportHistory: [],
      importOpen: false,
    });
    return true;
  },

  removeWorkspace: (id) => {
    const state = get();
    const workspaces = state.workspaces.filter((w) => w.id !== id);
    writeJson(WORKSPACES_KEY, workspaces);
    if (state.currentWorkspaceId === id) {
      set({
        workspaces,
        dataset: null,
        currentWorkspaceId: null,
        pipelineSteps: [],
        pastSteps: [],
        futureSteps: [],
        quickFilters: [],
        sort: null,
        customSql: null,
        frozenColumns: [],
        columnWidths: {},
        result: initialResult,
        lastSavedAt: null,
        activeSection: 'preview',
      });
    } else {
      set({ workspaces });
    }
  },

  goHome: () => {
    const state = get();
    if (state.dataset) state.persistCurrentWorkspace();
    set({
      dataset: null,
      currentWorkspaceId: null,
      lastSavedAt: null,
      activeSection: 'preview',
      pipelineSteps: [],
      pastSteps: [],
      futureSteps: [],
      quickFilters: [],
      sort: null,
      customSql: null,
      columnWidths: {},
      frozenColumns: [],
      result: initialResult,
      importOpen: false,
    });
  },

  newAnalysis: () => {
    const state = get();
    if (state.dataset) state.persistCurrentWorkspace();
    set({
      dataset: null,
      activeSection: 'preview',
      pipelineSteps: [],
      pastSteps: [],
      futureSteps: [],
      quickFilters: [],
      sort: null,
      customSql: null,
      columnWidths: {},
      frozenColumns: [],
      result: initialResult,
      currentWorkspaceId: null,
      lastSavedAt: null,
      exportHistory: [],
      importOpen: true,
    });
  },

  setPipelineSteps: (steps, recordHistory = true) => {
    set((state) => ({
      pipelineSteps: steps,
      customSql: null,
      pastSteps: recordHistory ? [...state.pastSteps.slice(-(MAX_HISTORY - 1)), cloneSteps(state.pipelineSteps)] : state.pastSteps,
      futureSteps: recordHistory ? [] : state.futureSteps,
    }));
  },

  pushPipelineStep: (step) => {
    const state = get();
    get().setPipelineSteps([...state.pipelineSteps, step], true);
  },

  updatePipelineStep: (id, patch, recordHistory = false) => {
    const state = get();
    const previous = state.pipelineSteps;
    const next = previous.map((s) => s.id === id ? ({ ...s, ...patch } as PipelineStep) : s);
    if (next === previous) return;
    set({
      pipelineSteps: next,
      customSql: null,
      pastSteps: recordHistory ? [...state.pastSteps.slice(-(MAX_HISTORY - 1)), cloneSteps(previous)] : state.pastSteps,
      futureSteps: recordHistory ? [] : state.futureSteps,
    });
  },

  removePipelineStep: (id) => {
    const state = get();
    if (!state.pipelineSteps.some((s) => s.id === id)) return;
    get().setPipelineSteps(state.pipelineSteps.filter((s) => s.id !== id), true);
  },

  movePipelineStep: (id, direction) => {
    const state = get();
    const index = state.pipelineSteps.findIndex((s) => s.id === id);
    if (index < 0) return;
    const target = direction === 'up' ? index - 1 : index + 1;
    if (target < 0 || target >= state.pipelineSteps.length) return;
    const next = [...state.pipelineSteps];
    [next[index], next[target]] = [next[target], next[index]];
    get().setPipelineSteps(next, true);
  },

  togglePipelineStep: (id) => {
    const state = get();
    const next = state.pipelineSteps.map((s) => s.id === id ? ({ ...s, disabled: !s.disabled } as PipelineStep) : s);
    get().setPipelineSteps(next, true);
  },

  clearPipeline: () => {
    const state = get();
    if (state.pipelineSteps.length === 0) return;
    get().setPipelineSteps([], true);
  },

  undoPipeline: () => {
    const state = get();
    if (state.pastSteps.length === 0) return;
    const previous = state.pastSteps[state.pastSteps.length - 1];
    set({
      pipelineSteps: cloneSteps(previous),
      pastSteps: state.pastSteps.slice(0, -1),
      futureSteps: [cloneSteps(state.pipelineSteps), ...state.futureSteps].slice(0, MAX_HISTORY),
      customSql: null,
    });
  },

  redoPipeline: () => {
    const state = get();
    if (state.futureSteps.length === 0) return;
    const next = state.futureSteps[0];
    set({
      pipelineSteps: cloneSteps(next),
      pastSteps: [...state.pastSteps, cloneSteps(state.pipelineSteps)].slice(-MAX_HISTORY),
      futureSteps: state.futureSteps.slice(1),
      customSql: null,
    });
  },

  saveRecipe: (name) => {
    const state = get();
    const steps = cloneSteps(state.pipelineSteps);
    if (steps.length === 0) {
      get().pushToast('warning', 'No steps to save yet', 'Add at least one cleaning step, then save it as a reusable recipe.');
      return;
    }
    const recipe: PipelineRecipe = {
      id: newId('recipe'),
      name: name.trim() || ('Cleaning recipe ' + (state.recipes.length + 1)),
      steps,
      createdAt: Date.now(),
    };
    const recipes = [recipe, ...state.recipes.filter((r) => r.name !== recipe.name)];
    writeJson(RECIPES_KEY, recipes);
    set({ recipes });
    get().pushToast('success', 'Recipe saved', '“' + recipe.name + '” is now saved in this browser.');
  },

  applyRecipe: (id) => {
    const state = get();
    const recipe = state.recipes.find((r) => r.id === id);
    if (!recipe) return;
    const steps = recipe.steps.map((step) => ({ ...step, id: newId('step') })) as PipelineStep[];
    get().setPipelineSteps(cloneSteps(steps), true);
    get().pushToast('success', 'Recipe applied', '“' + recipe.name + '” has been applied to the current data. Adjust the steps as needed.');
  },

  deleteRecipe: (id) => {
    const recipes = get().recipes.filter((r) => r.id !== id);
    writeJson(RECIPES_KEY, recipes);
    set({ recipes });
  },

  addQuickFilter: (filter) => set((state) => ({ quickFilters: [...state.quickFilters, filter], customSql: null })),
  removeQuickFilter: (id) => set((state) => ({ quickFilters: state.quickFilters.filter((f) => f.id !== id), customSql: null })),
  clearQuickFilters: () => set({ quickFilters: [], customSql: null }),

  setSort: (sort) => set({ sort, customSql: null }),
  toggleSort: (column) => set((state) => {
    const current = state.sort;
    if (!current || current.column !== column) return { sort: { column, direction: 'asc' as const }, customSql: null };
    if (current.direction === 'asc') return { sort: { column, direction: 'desc' as const }, customSql: null };
    return { sort: null, customSql: null };
  }),

  setCustomSql: (sql) => {
    const trimmed = sql.trim();
    set({ customSql: trimmed.length > 0 ? trimmed : null });
  },
  clearCustomSql: () => set({ customSql: null }),

  setColumnWidth: (column, width) => set((state) => ({ columnWidths: { ...state.columnWidths, [column]: width } })),
  resetColumnWidths: () => set({ columnWidths: {} }),
  toggleFrozenColumn: (column) => set((state) => {
    const exists = state.frozenColumns.includes(column);
    if (exists) return { frozenColumns: state.frozenColumns.filter((c) => c !== column) };
    if (state.frozenColumns.length >= 3) return state;
    return { frozenColumns: [...state.frozenColumns, column] };
  }),
  setFrozenColumns: (columns) => set({ frozenColumns: columns.slice(0, 3) }),

  beginQuery: (sql) => {
    let nextVersion = 0;
    set((state) => {
      nextVersion = state.result.version + 1;
      return {
        result: {
          sql,
          columns: state.result.sql === sql ? state.result.columns : [],
          rowCount: state.result.sql === sql ? state.result.rowCount : 0,
          elapsedMs: 0,
          loading: true,
          error: null,
          version: nextVersion,
        },
      };
    });
    return nextVersion;
  },

  completeQuery: (version, data) => set((state) => {
    if (state.result.version !== version) return state;
    return { result: { ...state.result, columns: data.columns, rowCount: data.rowCount, elapsedMs: data.elapsedMs, loading: false, error: null } };
  }),

  failQuery: (version, error) => set((state) => {
    if (state.result.version !== version) return state;
    return { result: { ...state.result, columns: [], rowCount: 0, loading: false, error } };
  }),
  bumpQueryNonce: () => set((state) => ({ queryNonce: state.queryNonce + 1 })),

  addExportRecord: (record) => set((state) => ({ exportHistory: [record, ...state.exportHistory].slice(0, 20) })),
  clearExportHistory: () => set({ exportHistory: [] }),

  pushToast: (kind, title, message) => {
    const id = newId('toast');
    set((state) => ({ toasts: [...state.toasts.slice(-4), { id, kind, title, message }] }));
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }));
      }, kind === 'error' ? 6500 : 4200);
    }
    return id;
  },
  dismissToast: (id) => set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),
  dismissToastsByKind: (kind) => set((state) => ({ toasts: state.toasts.filter((t) => t.kind !== kind) })),
}));

/** Resolve the effective SQL for the current view. */
export function getEffectiveSql(state: Pick<AppState, 'dataset' | 'pipelineSteps' | 'quickFilters' | 'sort' | 'customSql'>): string {
  if (state.customSql && state.customSql.trim()) return state.customSql.trim().replace(/;\s*$/, '');
  if (!state.dataset) return '';
  try {
    return compileEffectiveSql(state.dataset.rawTable, state.dataset.columns, state.pipelineSteps, state.quickFilters, state.sort);
  } catch {
    return 'SELECT * FROM "' + state.dataset.rawTable.replace(/"/g, '""') + '"';
  }
}

export const selectEffectiveSql = (state: AppState): string => getEffectiveSql(state);
export const selectEnabledStepCount = (state: AppState): number => state.pipelineSteps.filter((s) => !s.disabled).length;

export function stepsEqualForUi(a: PipelineStep[], b: PipelineStep[]): boolean {
  return stepsEqual(a, b);
}
