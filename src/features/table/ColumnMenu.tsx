import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, FormEvent } from 'react';
import {
  ArrowDownNarrowWide, ArrowUpNarrowWide, Braces, Check, LoaderCircle, Plus, RotateCcw, Search,
  SearchX, Snowflake, X,
} from 'lucide-react';
import type { QueryEngine } from '../../engine/types';
import type { QuickFilter, ToastKind, ViewFilterOperator } from '../../types';
import { useAppStore } from '../../store/useAppStore';
import {
  FILTER_DEBOUNCE_MS,
  FILTER_OPERATORS,
  FILTER_VALUE_LIMIT,
  MAX_FROZEN_COLUMNS,
  clampValue,
  createQuickFilter,
  describeQuickFilter,
  displayValueOption,
  normalizeColumnValues,
  truncateChipValue,
} from './model';
import type { ConditionOperator, ResolvedColumn, ValueOption } from './model';

export interface ColumnMenuAnchor {
  rect: DOMRect;
  element: HTMLElement | null;
}

export interface ColumnMenuProps {
  engine: QueryEngine;
  column: ResolvedColumn;
  anchor: ColumnMenuAnchor;
  onClose: (refocusTrigger?: boolean) => void;
  onToast: (kind: ToastKind, title: string, message?: string) => void;
}

const MENU_WIDTH = 356;

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  if (error && typeof error === 'object') {
    const record = error as { message?: unknown };
    if (typeof record.message === 'string' && record.message) return record.message;
    try {
      return JSON.stringify(error);
    } catch {
      /* ignore */
    }
  }
  return "Couldn't load column values";
}

function computeMenuPosition(rect: DOMRect): { left: number; top: number; width: number; maxHeight: number } {
  const margin = 12;
  const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800;
  const width = Math.min(MENU_WIDTH, Math.max(280, viewportW - margin * 2));
  const left = clampValue(rect.left, margin, Math.max(margin, viewportW - width - margin));
  const spaceBelow = viewportH - rect.bottom - margin - 6;
  const spaceAbove = rect.top - margin - 6;
  const ideal = 580;
  let top: number;
  let maxHeight: number;
  if (spaceBelow >= ideal || spaceBelow >= spaceAbove) {
    top = Math.max(margin, rect.bottom + 6);
    maxHeight = Math.max(160, viewportH - top - margin);
  } else {
    maxHeight = Math.max(160, Math.min(ideal, spaceAbove));
    top = Math.max(margin, rect.top - maxHeight - 6);
  }
  maxHeight = Math.max(140, Math.min(maxHeight, viewportH - top - margin));
  return { left, top, width, maxHeight };
}

function toastMessageForFilter(filter: QuickFilter): string {
  const description = describeQuickFilter(filter);
  const full = description.full;
  return full.length > 96 ? full.slice(0, 96) + '…' : full;
}

type FilterMode = 'values' | 'condition';

export function ColumnMenu({ engine, column, anchor, onClose, onToast }: ColumnMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const position = useMemo(() => computeMenuPosition(anchor.rect), [anchor.rect]);

  // Store slices
  const resultSql = useAppStore((state) => state.result.sql);
  const resultVersion = useAppStore((state) => state.result.version);
  const resultLoading = useAppStore((state) => state.result.loading);
  const sort = useAppStore((state) => state.sort);
  const frozenColumns = useAppStore((state) => state.frozenColumns);
  const setSort = useAppStore((state) => state.setSort);
  const toggleFrozenColumn = useAppStore((state) => state.toggleFrozenColumn);
  const addQuickFilter = useAppStore((state) => state.addQuickFilter);

  // Filter UI state
  const [mode, setMode] = useState<FilterMode>('values');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [options, setOptions] = useState<ValueOption[]>([]);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [retryNonce, setRetryNonce] = useState(0);
  const [operator, setOperator] = useState<ConditionOperator>('eq');
  const [conditionValue, setConditionValue] = useState('');
  const [validation, setValidation] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const latestRef = useRef({ sql: resultSql, version: resultVersion });
  latestRef.current.sql = resultSql;
  latestRef.current.version = resultVersion;

  const isFrozen = frozenColumns.includes(column.name);
  const frozenCount = frozenColumns.length;
  const atFreezeLimit = !isFrozen && frozenCount >= MAX_FROZEN_COLUMNS;
  const sortDirection = sort && sort.column === column.name ? sort.direction : null;

  // ── Close on Escape / outside click / table scroll / resize ───────────────
  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if ((target as HTMLElement).closest?.('[data-table-menu-trigger]')) return;
      onClose(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose(true);
      }
    };
    const handleScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      // Only a real table/window scroll moves the anchor. Some browsers emit
      // zero-delta scroll events on intermediate containers when a button is
      // focused/clicked; closing on those makes the menu flash open and vanish.
      const element = target instanceof Element ? target : null;
      const isRealScrollContainer = target === document || target === document.documentElement || target === document.body
        || Boolean(element?.classList?.contains('tbl-scroll'));
      if (!isRealScrollContainer) return;
      onClose(false);
    };
    const handleResize = () => onClose(false);
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleResize);
    };
  }, [onClose]);

  // Close if the underlying result is replaced while the menu is open.
  const initialVersionRef = useRef(resultVersion);
  useEffect(() => {
    if (resultVersion !== initialVersionRef.current) onClose(false);
  }, [resultVersion, onClose]);

  // Debounce value search (200ms). The initial open fetches immediately.
  useEffect(() => {
    const trimmed = search.trim();
    if (trimmed === debouncedSearch) return;
    const timer = window.setTimeout(() => setDebouncedSearch(trimmed), FILTER_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [search, debouncedSearch]);

  // Fetch distinct values for the current result.sql.
  useEffect(() => {
    if (mode !== 'values') return;
    if (resultLoading) {
      setStatus('loading');
      setOptions([]);
      setFetchError(null);
      setSelected(new Set());
      return;
    }
    if (!resultSql) {
      setStatus('error');
      setFetchError('No query result to read yet.');
      setOptions([]);
      return;
    }
    const capturedSql = resultSql;
    const capturedVersion = resultVersion;
    const seq = ++requestSeqRef.current;
    let cancelled = false;
    setStatus('loading');
    setFetchError(null);
    setSelected(new Set());
    engine.getColumnValues(capturedSql, column.name, debouncedSearch, FILTER_VALUE_LIMIT).then(
      (values) => {
        if (cancelled || seq !== requestSeqRef.current) return;
        if (latestRef.current.version !== capturedVersion || latestRef.current.sql !== capturedSql) return;
        setOptions(normalizeColumnValues(values as ReadonlyArray<{ value: unknown; count: unknown }>));
        setStatus('ready');
      },
      (error) => {
        if (cancelled || seq !== requestSeqRef.current) return;
        if (latestRef.current.version !== capturedVersion || latestRef.current.sql !== capturedSql) return;
        setOptions([]);
        setFetchError(errorText(error));
        setStatus('error');
      },
    );
    return () => {
      cancelled = true;
    };
  }, [mode, debouncedSearch, resultSql, resultVersion, resultLoading, column.name, engine, retryNonce]);

  // ── Actions ───────────────────────────────────────────────────────────────
  const applySort = useCallback((direction: 'asc' | 'desc') => {
    setSort({ column: column.name, direction });
    onClose(false);
  }, [column.name, onClose, setSort]);

  const clearSort = useCallback(() => {
    setSort(null);
    onClose(false);
  }, [onClose, setSort]);

  const handleFreezeToggle = () => {
    if (atFreezeLimit) return;
    toggleFrozenColumn(column.name);
  };

  const addFilter = useCallback((filter: QuickFilter) => {
    addQuickFilter(filter);
    onToast('success', 'Quick filter added', toastMessageForFilter(filter));
    onClose(false);
  }, [addQuickFilter, onClose, onToast]);

  // ── Values mode helpers ───────────────────────────────────────────────────
  const selectable = useMemo(() => options.filter((option) => !option.isNull), [options]);
  const allSelected = selectable.length > 0 && selectable.every((option) => selected.has(option.key));
  const maxCount = useMemo(() => options.reduce((max, option) => Math.max(max, option.count), 0) || 1, [options]);
  const searching = search.trim() !== debouncedSearch;
  const isFetching = status === 'loading';

  const toggleAll = () => {
    if (selectable.length === 0) return;
    setSelected(allSelected ? new Set<string>() : new Set(selectable.map((option) => option.key)));
  };

  const toggleOne = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const applyMulti = () => {
    const values = selectable.filter((option) => selected.has(option.key)).map((option) => option.value ?? '');
    if (values.length === 0) return;
    addFilter(createQuickFilter({ column: column.name, operator: 'in', values }));
  };

  const pickSingleValue = (option: ValueOption) => {
    if (option.isNull) {
      addFilter(createQuickFilter({ column: column.name, operator: 'is_null' }));
      return;
    }
    addFilter(createQuickFilter({ column: column.name, operator: 'eq', value: option.value ?? '' }));
  };

  const switchToCondition = (presetOperator?: ConditionOperator, presetValue?: string) => {
    setValidation(null);
    if (presetOperator) setOperator(presetOperator);
    if (presetValue !== undefined) setConditionValue(presetValue);
    setMode('condition');
  };

  const operatorMeta = FILTER_OPERATORS.find((item) => item.value === operator) ?? FILTER_OPERATORS[0];
  const needsValue = operatorMeta.needsValue;

  const handleConditionSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (needsValue && conditionValue.trim() === '') {
      setValidation('Enter a value before adding the filter.');
      return;
    }
    const value = needsValue ? conditionValue.trim() : undefined;
    addFilter(createQuickFilter({ column: column.name, operator, value }));
  };

  const placeholder = column.family === 'number'
    ? 'e.g. 100 or 99.5'
    : column.family === 'temporal'
      ? 'e.g. 2024-01-02'
      : 'Enter a value to match…';

  return (
    <div
      ref={menuRef}
      className="tbl-menu"
      role="dialog"
      aria-modal="false"
      aria-label={column.name + ' column actions'}
      data-testid="table-menu"
      data-col={column.name}
      tabIndex={-1}
      style={{ left: position.left, top: position.top, width: position.width, maxHeight: position.maxHeight }}
    >
      <div className="tbl-menu-head">
        <div className="tbl-menu-head-main">
          <span className="tbl-type-dot" data-family={column.family} aria-hidden="true" />
          <span className="tbl-menu-colname" title={column.name}>{column.name}</span>
          <span className="badge badge-muted tbl-menu-type" title={column.type}>{column.type}</span>
        </div>
        <button
          type="button"
          className="icon-btn tbl-menu-close"
          aria-label="Close column menu"
          onClick={() => onClose(true)}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="tbl-menu-body">
        {/* Sort ------------------------------------------------------------ */}
        <section className="tbl-menu-section" aria-label="Sort">
          <div className="tbl-menu-label">
            <span>Sort</span>
            {sortDirection ? <span className="tbl-menu-status">Current: {sortDirection === 'asc' ? 'Ascending' : 'Descending'}</span> : null}
          </div>
          <div className="tbl-sort-grid">
            <button
              type="button"
              className={'tbl-sort-opt' + (sortDirection === 'asc' ? ' is-active' : '')}
              data-testid="table-sort-asc"
              aria-pressed={sortDirection === 'asc'}
              onClick={() => applySort('asc')}
            >
              <ArrowUpNarrowWide size={14} aria-hidden="true" /> Ascending
            </button>
            <button
              type="button"
              className={'tbl-sort-opt' + (sortDirection === 'desc' ? ' is-active' : '')}
              data-testid="table-sort-desc"
              aria-pressed={sortDirection === 'desc'}
              onClick={() => applySort('desc')}
            >
              <ArrowDownNarrowWide size={14} aria-hidden="true" /> Descending
            </button>
            <button
              type="button"
              className="tbl-sort-opt tbl-sort-opt--clear"
              data-testid="table-sort-clear"
              onClick={clearSort}
              disabled={!sort}
              title={sort ? 'Clear sort' : 'No sort applied'}
            >
              <X size={13} aria-hidden="true" /> Clear
            </button>
          </div>
        </section>

        {/* Freeze ---------------------------------------------------------- */}
        <section className="tbl-menu-section" aria-label="Freeze columns">
          <div className="tbl-menu-label">
            <span>Freeze columns</span>
            <span className="tbl-menu-status">Frozen {frozenCount} / {MAX_FROZEN_COLUMNS}</span>
          </div>
          <button
            type="button"
            className={'tbl-freeze-btn' + (isFrozen ? ' is-frozen' : '')}
            data-testid="table-freeze-toggle"
            aria-pressed={isFrozen}
            disabled={atFreezeLimit}
            onClick={handleFreezeToggle}
          >
            <Snowflake size={14} aria-hidden="true" />
            <span>{isFrozen ? 'Unfreeze this column' : 'Freeze this column'}</span>
            {isFrozen
              ? <span className="badge badge-lime tbl-freeze-badge">Frozen</span>
              : <span className="tbl-menu-count">{frozenCount} / {MAX_FROZEN_COLUMNS}</span>}
          </button>
          {atFreezeLimit ? (
            <p className="tbl-menu-note">You can freeze up to {MAX_FROZEN_COLUMNS} columns. Unfreeze one first.</p>
          ) : null}
          {frozenColumns.length > 0 ? (
            <div className="tbl-frozen-list" aria-label="Frozen columns">
              <span className="tbl-menu-sublabel">Frozen columns</span>
              {frozenColumns.map((name) => (
                <span key={name} className={'tbl-frozen-mini' + (name === column.name ? ' is-current' : '')}>
                  <span className="tbl-frozen-mini-name" title={name}>{name}</span>
                  <button
                    type="button"
                    className="tbl-frozen-mini-x"
                    aria-label={'Unfreeze ' + name}
                    title={'Unfreeze ' + name}
                    onClick={() => toggleFrozenColumn(name)}
                  >
                    <X size={10} aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          ) : null}
        </section>

        {/* Filter ---------------------------------------------------------- */}
        <section className="tbl-menu-section tbl-menu-section--filter" aria-label="Quick filter">
          <div className="tbl-menu-label">
            <span>Quick filter</span>
            <span className="tbl-menu-status">Applies to the current result only</span>
          </div>
          <div className="tbl-tabs" role="tablist" aria-label="Filter mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'values'}
              className={'tbl-tab' + (mode === 'values' ? ' is-active' : '')}
              data-testid="table-filter-values"
              onClick={() => setMode('values')}
            >
              Filter by values
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'condition'}
              className={'tbl-tab' + (mode === 'condition' ? ' is-active' : '')}
              data-testid="table-filter-by-condition"
              onClick={() => switchToCondition()}
            >
              Filter by condition
            </button>
          </div>

          {mode === 'values' ? (
            <div className="tbl-filter-values" role="tabpanel" aria-label="Filter by values" data-testid="table-filter-values-panel">
              <div className="tbl-search">
                <Search size={14} aria-hidden="true" />
                <input
                  type="text"
                  className="input input-sm tbl-search-input"
                  data-testid="table-filter-search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={'Search ' + column.name + ' values…'}
                  aria-label={'Search values in ' + column.name}
                  autoComplete="off"
                  spellCheck={false}
                  autoFocus
                />
                {searching || isFetching ? (
                  <span className="tbl-search-spinner" aria-hidden="true"><LoaderCircle size={14} className="tbl-rotate" /></span>
                ) : search ? (
                  <button
                    type="button"
                    className="tbl-search-clear"
                    aria-label="Clear search"
                    onClick={() => setSearch('')}
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                ) : null}
              </div>

              {status === 'error' ? (
                <div className="tbl-values-state">
                  <div className="tbl-values-error">{fetchError ?? "Couldn't load column values"}</div>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    data-testid="table-filter-retry"
                    onClick={() => setRetryNonce((value) => value + 1)}
                  >
                    <RotateCcw size={12} aria-hidden="true" /> Retry
                  </button>
                </div>
              ) : status === 'loading' || status === 'idle' ? (
                <div className="tbl-values" aria-busy="true" data-testid="table-filter-values-loading">
                  <div className="tbl-values-skeleton">
                    {resultLoading ? (
                      <div className="tbl-values-waiting">
                        <span className="spinner" aria-hidden="true" /> Waiting for the current query to finish before loading values…
                      </div>
                    ) : null}
                    {[58, 42, 72, 50, 64, 46].map((width, index) => (
                      <div className="tbl-values-sk-row" key={index}>
                        <span className="skeleton tbl-values-sk-check" aria-hidden="true" />
                        <span className="skeleton tbl-values-sk-text" style={{ width: width + '%' }} aria-hidden="true" />
                        <span className="skeleton tbl-values-sk-count" aria-hidden="true" />
                      </div>
                    ))}
                  </div>
                </div>
              ) : options.length === 0 ? (
                <div className="tbl-values-state" data-testid="table-filter-empty">
                  <SearchX size={20} aria-hidden="true" />
                  <div className="tbl-values-empty-text">
                    {debouncedSearch
                      ? <>No values contain <b>“{debouncedSearch}”</b></>
                      : 'This column has no values to filter by.'}
                  </div>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    data-testid="table-filter-no-results-condition"
                    onClick={() => switchToCondition(debouncedSearch ? 'contains' : 'eq', debouncedSearch)}
                  >
                    {debouncedSearch ? 'Filter by condition instead: contains “' + truncateChipValue(debouncedSearch, 10) + '”' : 'Filter by condition instead'}
                  </button>
                </div>
              ) : (
                <>
                  <div className="tbl-values">
                    <div className="tbl-values-head">
                      <input
                        type="checkbox"
                        className="tbl-check"
                        checked={allSelected}
                        ref={(element) => {
                          if (element) element.indeterminate = !allSelected && selected.size > 0;
                        }}
                        onChange={toggleAll}
                        disabled={selectable.length === 0}
                        aria-label="Select all shown"
                      />
                      <button type="button" className="tbl-values-all-label" onClick={toggleAll} disabled={selectable.length === 0}>
                        Select all shown
                      </button>
                      <span className="tbl-values-head-info">
                        {options.length} {options.length === 1 ? 'value' : 'values'}{options.length >= FILTER_VALUE_LIMIT ? ' · first ' + FILTER_VALUE_LIMIT + ' only' : ''}
                      </span>
                    </div>
                    <div className="tbl-values-scroll" role="listbox" aria-multiselectable="true" aria-label={column.name + ' distinct values'}>
                      {options.map((option) => {
                        if (option.isNull) {
                          return (
                            <div className="tbl-value-row is-null" key={option.key}>
                              <span className="tbl-check-spacer" aria-hidden="true" />
                              <button
                                type="button"
                                className="tbl-value-btn"
                                data-testid="table-filter-value"
                                data-value="__null__"
                                onClick={() => pickSingleValue(option)}
                                title="Filter to null values (is_null)"
                              >
                                <span className="tbl-value-text tbl-value-nulltext">NULL</span>
                              </button>
                              <span className="tbl-value-count">Null</span>
                            </div>
                          );
                        }
                        const isSelected = selected.has(option.key);
                        const barWidth = Math.max(4, Math.round((option.count / maxCount) * 100)) + '%';
                        return (
                          <div
                            key={option.key}
                            className={'tbl-value-row' + (isSelected ? ' is-selected' : '')}
                            style={{ '--tbl-bar': barWidth } as CSSProperties}
                            role="option"
                            aria-selected={isSelected}
                          >
                            <input
                              type="checkbox"
                              className="tbl-check"
                              checked={isSelected}
                              onChange={() => toggleOne(option.key)}
                              aria-label={'Select value ' + displayValueOption(option.value)}
                              data-testid="table-filter-value-checkbox"
                              data-value={option.value ?? ''}
                            />
                            <button
                              type="button"
                              className="tbl-value-btn"
                              data-testid="table-filter-value"
                              data-value={option.value ?? ''}
                              onClick={() => pickSingleValue(option)}
                              title={'Click to filter now: ' + column.name + ' equals ' + displayValueOption(option.value)}
                            >
                              <span className="tbl-value-text">{displayValueOption(option.value)}</span>
                            </button>
                            <span className="tbl-value-count" title={'Appears ' + option.count + (option.count === 1 ? ' time' : ' times')}>{option.count.toLocaleString('en-US')}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  <div className="tbl-values-foot">
                    <span className="tbl-values-sel">
                      {selected.size > 0 ? selected.size + ' selected · adds an IN condition' : 'Click a value to filter instantly, or check several values.'}
                    </span>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm tbl-values-apply"
                      data-testid="table-filter-apply"
                      disabled={selected.size === 0}
                      onClick={applyMulti}
                    >
                      <Plus size={13} aria-hidden="true" /> Add filter{selected.size > 0 ? ' (' + selected.size + ')' : ''}
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <form className="tbl-filter-form" role="tabpanel" aria-label="Filter by condition" onSubmit={handleConditionSubmit}>
              <label className="tbl-form-field">
                <span className="tbl-menu-sublabel">Operator</span>
                <select
                  className="select select-sm"
                  data-testid="table-filter-operator"
                  value={operator}
                  onChange={(event) => {
                    setOperator(event.target.value as ConditionOperator);
                    setValidation(null);
                  }}
                  aria-label="Filter operator"
                >
                  {FILTER_OPERATORS.map((item) => (
                    <option key={item.value} value={item.value}>{item.label}</option>
                  ))}
                </select>
              </label>
              {needsValue ? (
                <label className="tbl-form-field">
                  <span className="tbl-menu-sublabel">Compare value</span>
                  <input
                    type="text"
                    className="input input-sm"
                    data-testid="table-filter-value-input"
                    value={conditionValue}
                    onChange={(event) => {
                      setConditionValue(event.target.value);
                      setValidation(null);
                    }}
                    placeholder={placeholder}
                    aria-label="Filter compare value"
                    inputMode={column.family === 'number' ? 'decimal' : undefined}
                    autoComplete="off"
                    spellCheck={false}
                    autoFocus
                  />
                </label>
              ) : (
                <p className="tbl-menu-note">
                  {operator === 'is_null'
                    ? 'No value needed: keeps rows where ' + column.name + ' is NULL.'
                    : 'No value needed: keeps rows where ' + column.name + ' is not NULL.'}
                </p>
              )}
              <p className="tbl-menu-hint">
                {column.family === 'number'
                  ? 'Enter the number directly for numeric columns (e.g. 100 or 99.5). It is stored as text in the filter and compared by the compiler using the column type.'
                  : column.family === 'temporal'
                    ? 'Enter dates and times in ISO format, e.g. 2024-01-02 or 2024-01-02T03:04:05Z.'
                    : 'Text conditions such as equals / contains compare using the current column type. For nulls, use the “is empty” operator.'}
              </p>
              {validation ? <p className="tbl-form-error" role="alert">{validation}</p> : null}
              <button
                type="submit"
                className="btn btn-primary btn-sm tbl-form-submit"
                data-testid="table-filter-apply"
                disabled={needsValue && conditionValue.trim() === ''}
              >
                <Plus size={13} aria-hidden="true" /> Add filter
              </button>
            </form>
          )}
        </section>

        <div className="tbl-menu-foot">
          <Braces size={12} aria-hidden="true" />
          <span>Filters never modify the raw data; sorting or filtering switches back to the auto-generated pipeline.</span>
        </div>
      </div>
    </div>
  );
}
