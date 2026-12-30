import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  Columns3,
  CopyCheck,
  Eraser,
  Info,
  ListFilter,
  Loader2,
  Merge,
  Pencil,
  Plus,
  Rows3,
  Scissors,
  Search,
  Sparkles,
  Trash2,
  Type,
  Wand2,
  X,
} from 'lucide-react';
import type { CastTargetType, ColumnMeta, FilterOperator, PipelineStep, PipelineStepType } from '../../types';
import {
  CAST_TARGET_LABELS,
  CAST_TARGET_TYPES,
  FILTER_OPERATORS,
  FILTER_OPERATOR_BY_VALUE,
  isBooleanColumnType,
  isNumericColumnType,
  isStringColumnType,
  isTemporalColumnType,
  quoteIdent,
  quoteLiteral,
  stepSummary,
  stepTitle,
  uniqueColumnName,
} from '../../lib/pipeline';
import type { PipelineAnalysis, StepAnalysis } from '../../lib/pipeline';
import { parseListInput, useOutsideClose } from './utils';

type IconComponent = typeof ListFilter;

export const STEP_ICONS: Record<PipelineStepType, IconComponent> = {
  filter: ListFilter,
  removeEmptyRows: Rows3,
  deduplicate: CopyCheck,
  renameColumn: Pencil,
  castColumn: Type,
  splitColumn: Scissors,
  mergeColumns: Merge,
  dropColumns: Columns3,
  removeEmptyColumns: Eraser,
  trim: Wand2,
};

type FilterStep = Extract<PipelineStep, { type: 'filter' }>;
type RemoveEmptyRowsStep = Extract<PipelineStep, { type: 'removeEmptyRows' }>;
type DeduplicateStep = Extract<PipelineStep, { type: 'deduplicate' }>;
type RenameStep = Extract<PipelineStep, { type: 'renameColumn' }>;
type CastStep = Extract<PipelineStep, { type: 'castColumn' }>;
type SplitStep = Extract<PipelineStep, { type: 'splitColumn' }>;
type MergeStep = Extract<PipelineStep, { type: 'mergeColumns' }>;
type DropStep = Extract<PipelineStep, { type: 'dropColumns' }>;
type RemoveEmptyColumnsStep = Extract<PipelineStep, { type: 'removeEmptyColumns' }>;
type TrimStep = Extract<PipelineStep, { type: 'trim' }>;

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f\u2028\u2029]/;

// ── Column controls ──────────────────────────────────────────────────────────

interface ColumnSelectProps {
  value: string;
  options: ColumnMeta[];
  onChange: (name: string) => void;
  testId: string;
  ariaLabel: string;
  autoFocus?: boolean;
}

function ColumnSelect({ value, options, onChange, testId, ariaLabel, autoFocus }: ColumnSelectProps) {
  const known = options.some((option) => option.name === value);
  const showMissing = value !== '' && !known;
  return (
    <select
      className="select input-sm clean-select"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      data-testid={testId}
      aria-label={ariaLabel}
      data-autofocus={autoFocus ? 'true' : undefined}
    >
      {value === '' ? <option value="">Select a column</option> : null}
      {showMissing ? <option value={value}>{value} (column no longer exists)</option> : null}
      {options.map((option) => (
        <option key={option.name} value={option.name}>{option.name} · {option.type}</option>
      ))}
    </select>
  );
}

interface ColumnMultiPickerProps {
  options: ColumnMeta[];
  selected: string[];
  onChange: (next: string[]) => void;
  ariaLabel: string;
  testId?: string;
  pickerTestId?: string;
  triggerLabel?: string;
  ordered?: boolean;
  maxSelected?: number;
  autoFocusTrigger?: boolean;
}

function ColumnMultiPicker({
  options,
  selected,
  onChange,
  ariaLabel,
  testId,
  pickerTestId,
  triggerLabel,
  ordered = false,
  maxSelected,
  autoFocusTrigger = false,
}: ColumnMultiPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
  }, []);
  useOutsideClose(rootRef, open, close);

  const optionNames = new Set(options.map((option) => option.name));
  const selectedSet = new Set(selected);
  const keyword = query.trim().toLowerCase();
  const filtered = keyword === ''
    ? options
    : options.filter((option) => option.name.toLowerCase().includes(keyword) || option.type.toLowerCase().includes(keyword));
  const atMax = typeof maxSelected === 'number' && selected.length >= maxSelected;
  const selectedMeta = selected.map((name) => ({ name, meta: options.find((option) => option.name === name) }));

  const toggle = (name: string) => {
    if (selectedSet.has(name)) {
      onChange(selected.filter((item) => item !== name));
      return;
    }
    if (atMax) return;
    onChange([...selected, name]);
  };

  return (
    <div className="clean-multi" ref={rootRef}>
      {selected.length > 0 ? (
        <div className="clean-chips" data-testid={testId ? testId + '-chips' : undefined}>
          {selectedMeta.map(({ name, meta }, index) => (
            <span
              key={name}
              className={'clean-colchip' + (meta ? '' : ' is-missing')}
              title={meta ? name + ' · ' + meta.type : name + ' (column no longer exists)'}
              data-testid="clean-colchip"
            >
              {ordered ? <i className="clean-colchip-order">{index + 1}</i> : null}
              <span className="clean-colchip-name">{name}</span>
              {meta ? null : <AlertTriangle size={11} />}
              <button
                type="button"
                className="clean-colchip-x"
                aria-label={'Remove column ' + name}
                onClick={() => onChange(selected.filter((item) => item !== name))}
              >
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      <button
        type="button"
        className="clean-picker-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        data-testid={pickerTestId}
        data-autofocus={autoFocusTrigger ? 'true' : undefined}
      >
        <Plus size={13} />
        <span>{triggerLabel ?? (selected.length > 0 ? 'Add more columns' : 'Select columns')}</span>
        <span className="clean-picker-count">{selected.length}/{options.length}</span>
      </button>
      {open ? (
        <div className="popover clean-picker-pop" role="dialog" aria-label={ariaLabel}>
          {options.length > 6 ? (
            <div className="clean-picker-search">
              <Search size={13} />
              <input
                className="clean-picker-input"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search columns or types…"
                aria-label="Search columns"
                autoFocus
                autoComplete="off"
                spellCheck={false}
              />
            </div>
          ) : null}
          <div className="clean-picker-list" role="listbox" aria-multiselectable="true" aria-label={ariaLabel}>
            {filtered.length === 0 ? (
              <div className="clean-picker-empty">{options.length === 0 ? 'No columns available' : 'No matching columns'}</div>
            ) : (
              filtered.map((option) => {
                const checked = selectedSet.has(option.name);
                const disabled = !checked && atMax;
                return (
                  <button
                    key={option.name}
                    type="button"
                    role="option"
                    aria-selected={checked}
                    disabled={disabled}
                    className={'clean-picker-item' + (checked ? ' is-selected' : '')}
                    onClick={() => toggle(option.name)}
                    title={option.name + ' · ' + option.type}
                  >
                    <span className="clean-picker-check">{checked ? <Check size={12} /> : null}</span>
                    <span className="clean-picker-name">{option.name}</span>
                    <span className="clean-picker-type">{option.type}</span>
                  </button>
                );
              })
            )}
          </div>
          <div className="clean-picker-foot">
            <span>{typeof maxSelected === 'number' ? 'Up to ' + maxSelected + ' cols · ' : ''}{selected.length} selected{selected.some((name) => !optionNames.has(name)) ? ' (includes missing columns)' : ''}</span>
            <div className="clean-picker-foot-actions">
              <button type="button" className="clean-linkbtn" onClick={() => onChange([])} disabled={selected.length === 0}>Clear</button>
              <button type="button" className="btn btn-primary btn-sm clean-picker-done" onClick={close}>Done</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ── Forms ────────────────────────────────────────────────────────────────────

interface FormProps<S extends PipelineStep> {
  step: S;
  columns: ColumnMeta[];
  onUpdate: (patch: Partial<PipelineStep>) => void;
}

function valuePlaceholder(type: string | undefined, operator: FilterOperator): string {
  const textOperator = operator === 'contains' || operator === 'not_contains' || operator === 'starts_with' || operator === 'ends_with';
  if (type && isNumericColumnType(type)) return textOperator ? 'Enter a text fragment, e.g. 100' : 'Enter a number, e.g. 100 or 12.5';
  if (type && isBooleanColumnType(type)) return 'true or false';
  if (type && isTemporalColumnType(type)) return 'e.g. 2025-01-01';
  if (textOperator) return 'Enter a text fragment';
  return 'Enter a value to compare';
}

function FilterForm({ step, columns, onUpdate }: FormProps<FilterStep>) {
  const operatorMeta = FILTER_OPERATOR_BY_VALUE[step.operator] ?? FILTER_OPERATORS[0];
  const columnMeta = columns.find((column) => column.name === step.column);
  const input = operatorMeta.input;
  const listText = step.value ?? (step.values ?? []).join(', ');
  const parsedValues = parseListInput(listText);
  return (
    <div className="clean-form">
      <div className="clean-form-row">
        <label className="field clean-field clean-field--col">
          <span className="field-label">Filter column</span>
          <ColumnSelect
            value={step.column}
            options={columns}
            onChange={(column) => onUpdate({ column })}
            testId="clean-step-filter-column"
            ariaLabel="Filter column"
            autoFocus={input === 'none'}
          />
        </label>
        <label className="field clean-field clean-field--op">
          <span className="field-label">Operator</span>
          <select
            className="select input-sm clean-select"
            value={operatorMeta.value}
            onChange={(event) => onUpdate({ operator: event.target.value as FilterOperator })}
            data-testid="clean-step-filter-operator"
            aria-label="Filter operator"
          >
            {FILTER_OPERATORS.map((operator) => (
              <option key={operator.value} value={operator.value}>{operator.label}</option>
            ))}
          </select>
        </label>
        {input === 'single' ? (
          <label className="field clean-field clean-field--grow">
            <span className="field-label">Compare value</span>
            <input
              className="input input-sm"
              type="text"
              value={step.value ?? ''}
              onChange={(event) => onUpdate({ value: event.target.value })}
              placeholder={valuePlaceholder(columnMeta?.type, step.operator)}
              data-testid="clean-step-filter-value"
              aria-label="Filter value"
              data-autofocus="true"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
        ) : null}
        {input === 'pair' ? (
          <>
            <label className="field clean-field clean-field--half">
              <span className="field-label">Lower bound</span>
              <input
                className="input input-sm"
                type="text"
                value={step.value ?? ''}
                onChange={(event) => onUpdate({ value: event.target.value })}
                placeholder="Lower bound"
                data-testid="clean-step-filter-value"
                aria-label="Lower bound"
                data-autofocus="true"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="field clean-field clean-field--half">
              <span className="field-label">Upper bound</span>
              <input
                className="input input-sm"
                type="text"
                value={step.value2 ?? ''}
                onChange={(event) => onUpdate({ value2: event.target.value })}
                placeholder="Upper bound"
                data-testid="clean-step-filter-value2"
                aria-label="Upper bound"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          </>
        ) : null}
        {input === 'list' ? (
          <label className="field clean-field clean-field--grow">
            <span className="field-label">Values to match</span>
            <input
              className="input input-sm"
              type="text"
              value={listText}
              onChange={(event) => {
                const raw = event.target.value;
                onUpdate({ value: raw, values: parseListInput(raw) });
              }}
              placeholder="Separate values with commas, e.g. East China, South China"
              data-testid="clean-step-filter-values"
              aria-label="Values to match (comma-separated)"
              data-autofocus="true"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
        ) : null}
      </div>
      {input === 'list' && parsedValues.length > 0 ? (
        <div className="clean-inline-chips">
          <span className="clean-inline-label">Will match {parsedValues.length} {parsedValues.length === 1 ? 'value' : 'values'}</span>
          {parsedValues.slice(0, 6).map((value, index) => (
            <span key={value + ':' + index} className="clean-mini-chip">{value}</span>
          ))}
          {parsedValues.length > 6 ? <span className="clean-mini-more">+{parsedValues.length - 6}</span> : null}
        </div>
      ) : null}
      <p className="clean-form-hint">
        {operatorMeta.hint}
        {columnMeta ? ' · Column type: ' + columnMeta.type : ''}
        {columnMeta && (step.operator === 'contains' || step.operator === 'not_contains' || step.operator === 'starts_with' || step.operator === 'ends_with') ? ' · Compared as text, case-insensitive; wildcards are escaped' : ''}
      </p>
    </div>
  );
}

function RemoveEmptyRowsForm({ step, columns, onUpdate }: FormProps<RemoveEmptyRowsStep>) {
  return (
    <div className="clean-form">
      <div className="field clean-field clean-field--full">
        <span className="field-label">Columns to check <em className="clean-field-opt">Optional · Leave blank for all current columns</em></span>
        <ColumnMultiPicker
          options={columns}
          selected={step.columns ?? []}
          onChange={(next) => onUpdate({ columns: next })}
          ariaLabel="Select columns to check for empty values"
          pickerTestId="clean-step-column-picker"
          triggerLabel="Select columns to check"
          autoFocusTrigger
        />
      </div>
      <p className="clean-form-hint">
        A row is removed when every selected column is NULL, an empty string, or whitespace only; <code>0</code> and <code>false</code> count as values.
        {columns.length === 0 ? ' No columns are available.' : step.columns && step.columns.length > 0 ? ' Unselected columns are ignored.' : ' With nothing selected, all current columns are checked (' + columns.length + ').'}
      </p>
    </div>
  );
}

function DeduplicateForm({ step, columns, onUpdate }: FormProps<DeduplicateStep>) {
  return (
    <div className="clean-form">
      <div className="field clean-field clean-field--full">
        <span className="field-label">Columns to dedupe by <em className="clean-field-opt">Optional · Leave blank to dedupe full rows</em></span>
        <ColumnMultiPicker
          options={columns}
          selected={step.columns ?? []}
          onChange={(next) => onUpdate({ columns: next })}
          ariaLabel="Select columns to dedupe by"
          pickerTestId="clean-step-column-picker"
          triggerLabel="Select dedupe columns"
          autoFocusTrigger
        />
      </div>
      <p className="clean-form-hint">
        Leave blank to use <code>SELECT DISTINCT *</code>. With columns selected, rows are grouped by those columns and the first row of each group is kept (ordered by all current columns, so results stay stable).
        {step.columns && step.columns.length > 0 ? ' Other columns in each group come from the first row after sorting.' : ' Currently deduping by the entire row.'}
      </p>
    </div>
  );
}

function autoRenameName(column: string, columns: ColumnMeta[]): string {
  if (!column) return '';
  const base = (column.length > 36 ? column.slice(0, 36) : column) + '_new';
  return uniqueColumnName(base, columns.map((item) => item.name));
}

function RenameForm({ step, columns, onUpdate }: FormProps<RenameStep>) {
  const trimmed = step.newName.trim();
  let error: string | null = null;
  if (!trimmed) error = 'Enter a new column name';
  else if (CONTROL_CHARS_RE.test(trimmed)) error = 'The new column name cannot contain line breaks or control characters';
  else if (trimmed === step.column) error = 'The new column name is the same as the current name';
  else if (columns.some((column) => column.name !== step.column && column.name === trimmed)) error = 'A column named "' + trimmed + '" already exists';
  const current = columns.find((column) => column.name === step.column);

  const changeColumn = (column: string) => {
    const autoOld = step.column ? autoRenameName(step.column, columns) : '';
    if (!step.newName.trim() || step.newName === autoOld) onUpdate({ column, newName: autoRenameName(column, columns) });
    else onUpdate({ column });
  };

  return (
    <div className="clean-form">
      <div className="clean-form-row">
        <label className="field clean-field clean-field--col">
          <span className="field-label">Current column</span>
          <ColumnSelect value={step.column} options={columns} onChange={changeColumn} testId="clean-step-rename-column" ariaLabel="Column to rename" />
        </label>
        <label className="field clean-field clean-field--grow">
          <span className="field-label">New name</span>
          <input
            className={'input input-sm' + (error ? ' is-invalid' : '')}
            value={step.newName}
            onChange={(event) => onUpdate({ newName: event.target.value })}
            placeholder="Enter a new column name"
            data-testid="clean-step-rename-name"
            data-autofocus="true"
            data-select-on-focus="true"
            autoComplete="off"
            spellCheck={false}
            aria-label="New column name"
            aria-invalid={Boolean(error)}
          />
        </label>
      </div>
      {error ? (
        <p className="clean-field-error" role="alert"><AlertTriangle size={12} /> {error}</p>
      ) : (
        <p className="clean-form-hint">Renames the column without changing its position or type{current ? ' (' + current.type + ')' : ''}. Later steps use the new name right away; references to the old name are skipped.</p>
      )}
    </div>
  );
}

function CastForm({ step, columns, onUpdate }: FormProps<CastStep>) {
  const current = columns.find((column) => column.name === step.column);
  const knownTarget = CAST_TARGET_TYPES.includes(step.targetType);
  return (
    <div className="clean-form">
      <div className="clean-form-row">
        <label className="field clean-field clean-field--col">
          <span className="field-label">Column to convert</span>
          <ColumnSelect value={step.column} options={columns} onChange={(column) => onUpdate({ column })} testId="clean-step-cast-column" ariaLabel="Column to change type" />
        </label>
        <label className="field clean-field clean-field--grow">
          <span className="field-label">Target type</span>
          <select
            className="select input-sm clean-select"
            value={step.targetType}
            onChange={(event) => onUpdate({ targetType: event.target.value as CastTargetType })}
            data-testid="clean-step-cast-target"
            aria-label="Target type"
            data-autofocus="true"
          >
            {!knownTarget ? <option value={step.targetType}>{step.targetType} (unsupported)</option> : null}
            {CAST_TARGET_TYPES.map((target) => (
              <option key={target} value={target}>{CAST_TARGET_LABELS[target]}</option>
            ))}
          </select>
        </label>
      </div>
      <p className="clean-form-hint">
        Converts safely with <code>TRY_CAST</code>: values that cannot be parsed become <code>NULL</code> instead of failing the query
        {current ? ' · Current type ' + current.type + ' → ' + step.targetType : ''}. Filter literals are generated for the new type after the change.
      </p>
    </div>
  );
}

function DropColumnsForm({ step, columns, onUpdate }: FormProps<DropStep>) {
  const selected = step.columns ?? [];
  const maxSelectable = Math.max(0, columns.length - 1);
  const allSelected = columns.length > 0 && columns.every((column) => selected.includes(column.name));
  return (
    <div className="clean-form">
      <div className="field clean-field clean-field--full">
        <span className="field-label">Columns to drop <em className="clean-field-opt">Keep at least 1 column</em></span>
        <ColumnMultiPicker
          options={columns}
          selected={selected}
          onChange={(next) => onUpdate({ columns: next })}
          ariaLabel="Select columns to drop"
          pickerTestId="clean-step-column-picker"
          triggerLabel="Select columns to drop"
          maxSelected={maxSelectable}
          autoFocusTrigger
        />
      </div>
      {allSelected ? (
        <p className="clean-field-error" role="alert"><AlertTriangle size={12} /> You cannot drop every column. Keep at least 1 column.</p>
      ) : (
        <p className="clean-form-hint">
          After dropping, later steps that still reference these columns are skipped safely with a notice; undo restores them.{columns.length <= 1 ? ' Only 1 column remains, so nothing else can be dropped.' : ' Up to ' + maxSelectable + ' ' + (maxSelectable === 1 ? 'column' : 'columns') + ' can be dropped.'}
        </p>
      )}
    </div>
  );
}

interface RemoveEmptyColumnsFormProps extends FormProps<RemoveEmptyColumnsStep> {
  probing: boolean;
  engineReady: boolean;
  onDetectEmpty: () => void;
}

function RemoveEmptyColumnsForm({ step, columns, onUpdate, probing, engineReady, onDetectEmpty }: RemoveEmptyColumnsFormProps) {
  const selected = step.columns ?? [];
  const maxSelectable = Math.max(0, columns.length - 1);
  const allSelected = columns.length > 0 && columns.every((column) => selected.includes(column.name));
  const hasSelected = selected.length > 0;
  return (
    <div className="clean-form">
      {hasSelected ? (
        <div className="clean-probe-box is-done">
          <span className="clean-probe-icon"><Check size={15} /></span>
          <div className="clean-probe-text">
            <strong>Filled in {selected.length} empty {selected.length === 1 ? 'column' : 'columns'}</strong>
            <span>These columns are entirely empty or whitespace in the current input. Adjust them as needed, or run the scan again.</span>
          </div>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={onDetectEmpty}
            disabled={probing || !engineReady || columns.length === 0}
            data-testid="clean-step-probe-empty"
          >
            {probing ? <Loader2 size={13} className="clean-spin" /> : <Sparkles size={13} />} {probing ? 'Scanning…' : 'Scan again'}
          </button>
        </div>
      ) : (
        <div className="clean-probe-box">
          <span className="clean-probe-icon"><Sparkles size={15} /></span>
          <div className="clean-probe-text">
            <strong>Scan first, then drop empty columns</strong>
            <span>Compile time cannot tell which columns are empty. Probe counts non-empty values in each column of the current input and fills in columns that are entirely empty or whitespace.</span>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={onDetectEmpty}
            disabled={probing || !engineReady || columns.length === 0}
            data-testid="clean-step-probe-empty"
            data-autofocus="true"
          >
            {probing ? <Loader2 size={13} className="clean-spin" /> : <Sparkles size={13} />} {probing ? 'Scanning…' : 'Probe empty columns'}
          </button>
        </div>
      )}
      <div className="field clean-field clean-field--full">
        <span className="field-label">Or choose empty columns manually <em className="clean-field-opt">This step is skipped when left blank</em></span>
        <ColumnMultiPicker
          options={columns}
          selected={selected}
          onChange={(next) => onUpdate({ columns: next })}
          ariaLabel="Select empty columns to drop"
          pickerTestId="clean-step-column-picker"
          triggerLabel="Select empty columns to drop"
          maxSelected={maxSelectable}
          autoFocusTrigger={hasSelected}
        />
      </div>
      {allSelected ? <p className="clean-field-error" role="alert"><AlertTriangle size={12} /> You cannot drop every column. Keep at least 1 column.</p> : null}
      <p className="clean-form-hint">
        {!engineReady
          ? 'The local engine is not ready yet. Probing will be available shortly, or you can select columns manually.'
          : hasSelected
            ? 'The scan result is a starting point—adjust it freely. Compilation generates an EXCLUDE clause for the selected columns and never changes the raw table.'
            : 'Probing only reads the input to this step and never changes the raw table. You can also pick columns manually and the compiler will drop them.'}
      </p>
    </div>
  );
}

function splitSuggestion(column: string, count: number, columns: ColumnMeta[], dropOriginal: boolean): string[] {
  const used = new Set(columns.filter((item) => !(dropOriginal && item.name === column)).map((item) => item.name));
  const base = (column || 'split').slice(0, 32);
  const names: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const name = uniqueColumnName(base + '_' + (index + 1), used);
    used.add(name);
    names.push(name);
  }
  return names;
}

function SplitForm({ step, columns, onUpdate }: FormProps<SplitStep>) {
  const dropOriginal = Boolean(step.dropOriginal);
  const count = Math.max(1, step.newColumns.length);
  const countOptions = Array.from(new Set<number>([2, 3, 4, 5, count])).sort((a, b) => a - b);
  const keptNames = new Set(columns.filter((item) => !(dropOriginal && item.name === step.column)).map((item) => item.name));
  const trimmed = step.newColumns.map((name) => name.trim());
  let error: string | null = null;
  if (trimmed.some((name) => name === '')) error = 'New column names cannot be empty';
  else if (trimmed.some((name) => CONTROL_CHARS_RE.test(name))) error = 'New column names cannot contain line breaks or control characters';
  else if (new Set(trimmed).size !== trimmed.length) error = 'New column names cannot duplicate each other';
  else {
    const conflict = trimmed.find((name) => keptNames.has(name));
    if (conflict) error = 'New column name "' + conflict + '" duplicates an existing column';
  }

  const changeColumn = (nextColumn: string) => {
    const autoOld = splitSuggestion(step.column, count, columns, dropOriginal);
    const wasAuto = step.newColumns.length === autoOld.length && step.newColumns.every((name, index) => name === autoOld[index]);
    if (wasAuto) onUpdate({ column: nextColumn, newColumns: splitSuggestion(nextColumn, count, columns, dropOriginal) });
    else onUpdate({ column: nextColumn });
  };

  const changeCount = (nextCount: number) => {
    const next = step.newColumns.slice(0, nextCount);
    const used = new Set(keptNames);
    next.forEach((name) => {
      if (name.trim()) used.add(name.trim());
    });
    const base = (step.column || 'split').slice(0, 32);
    for (let index = next.length; index < nextCount; index += 1) {
      const name = uniqueColumnName(base + '_' + (index + 1), used);
      used.add(name);
      next.push(name);
    }
    onUpdate({ newColumns: next });
  };

  const changeName = (index: number, value: string) => {
    const next = step.newColumns.slice();
    next[index] = value;
    onUpdate({ newColumns: next });
  };

  return (
    <div className="clean-form">
      <div className="clean-form-row">
        <label className="field clean-field clean-field--col">
          <span className="field-label">Split column</span>
          <ColumnSelect value={step.column} options={columns} onChange={changeColumn} testId="clean-step-split-column" ariaLabel="Column to split" />
        </label>
        <label className="field clean-field clean-field--half">
          <span className="field-label">Delimiter</span>
          <input
            className="input input-sm"
            value={step.delimiter}
            onChange={(event) => onUpdate({ delimiter: event.target.value })}
            placeholder="e.g. , or -"
            data-testid="clean-step-split-delimiter"
            aria-label="Split delimiter"
            data-autofocus="true"
            data-select-on-focus="true"
            autoComplete="off"
            spellCheck={false}
            maxLength={24}
          />
        </label>
        <label className="field clean-field clean-field--count">
          <span className="field-label">Split into</span>
          <select
            className="select input-sm clean-select"
            value={count}
            onChange={(event) => changeCount(Number(event.target.value))}
            data-testid="clean-step-split-count"
            aria-label="Number of columns"
          >
            {countOptions.map((option) => (
              <option key={option} value={option}>{option} {option === 1 ? 'column' : 'columns'}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="clean-form-row clean-form-row--names">
        {step.newColumns.map((name, index) => {
          const value = name.trim();
          const invalid = value === '' || CONTROL_CHARS_RE.test(value) || step.newColumns.some((other, otherIndex) => otherIndex !== index && other.trim() === value) || keptNames.has(value);
          return (
            <label key={index} className="field clean-field clean-field--name">
              <span className="field-label">New column {index + 1}</span>
              <input
                className={'input input-sm' + (invalid ? ' is-invalid' : '')}
                value={name}
                onChange={(event) => changeName(index, event.target.value)}
                placeholder={'Name for part ' + (index + 1)}
                data-testid={'clean-step-split-name-' + index}
                aria-label={'New column name ' + (index + 1)}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          );
        })}
      </div>
      <div className="clean-toggle-row">
        <button
          type="button"
          role="switch"
          aria-checked={dropOriginal}
          className="switch"
          data-testid="clean-step-split-drop"
          aria-label="Drop the original column after splitting"
          onClick={() => onUpdate({ dropOriginal: !dropOriginal })}
        />
        <span className="clean-toggle-label">Drop the original column</span>
        <span className="clean-toggle-sub">{dropOriginal ? 'The original is excluded from the result; new columns are appended at the end' : 'The original is kept; new columns are appended at the end'}</span>
      </div>
      {error ? (
        <p className="clean-field-error" role="alert"><AlertTriangle size={12} /> {error}</p>
      ) : (
        <p className="clean-form-hint">Splits on the full delimiter string (the UI supports 2–5 columns); missing positions and empty strings become NULL. With the original dropped, a new column can reuse its name.</p>
      )}
    </div>
  );
}

function MergeForm({ step, columns, onUpdate }: FormProps<MergeStep>) {
  const dropSource = Boolean(step.dropSource);
  const selected = step.columns ?? [];
  const keptNames = new Set(columns.filter((item) => !(dropSource && selected.includes(item.name))).map((item) => item.name));
  const nextName = step.newColumn.trim();
  const missing = selected.filter((name) => !columns.some((item) => item.name === name));
  let error: string | null = null;
  if (selected.length < 2 && missing.length === 0) error = 'Select at least 2 columns to merge';
  else if (missing.length > 0) error = 'Source column "' + missing[0] + '" no longer exists. Remove it before merging.';
  else if (!nextName) error = 'Enter a new column name';
  else if (CONTROL_CHARS_RE.test(nextName)) error = 'The new column name cannot contain line breaks or control characters';
  else if (keptNames.has(nextName)) error = 'A column named "' + nextName + '" already exists';
  const formula = !error && selected.length >= 2
    ? 'NULLIF(concat_ws(' + quoteLiteral(step.separator) + ', ' + selected.map((name) => 'CAST(' + quoteIdent(name) + ' AS VARCHAR)').join(', ') + "), '')"
    : '';
  return (
    <div className="clean-form">
      <div className="field clean-field clean-field--full">
        <span className="field-label">Columns to merge <em className="clean-field-opt">Joined in selection order · At least 2 columns</em></span>
        <ColumnMultiPicker
          options={columns}
          selected={selected}
          onChange={(next) => onUpdate({ columns: next })}
          ariaLabel="Select columns to merge"
          pickerTestId="clean-step-column-picker"
          triggerLabel="Select columns to merge"
          ordered
          autoFocusTrigger
        />
      </div>
      <div className="clean-form-row">
        <label className="field clean-field clean-field--half">
          <span className="field-label">Separator</span>
          <input
            className="input input-sm"
            value={step.separator}
            onChange={(event) => onUpdate({ separator: event.target.value })}
            placeholder="Optional; e.g. space, - or /"
            data-testid="clean-step-merge-separator"
            aria-label="Merge separator"
            autoComplete="off"
            spellCheck={false}
            maxLength={24}
          />
        </label>
        <label className="field clean-field clean-field--grow">
          <span className="field-label">New name</span>
          <input
            className={'input input-sm' + (error && nextName ? ' is-invalid' : '')}
            value={step.newColumn}
            onChange={(event) => onUpdate({ newColumn: event.target.value })}
            placeholder="Enter the merged column name"
            data-testid="clean-step-merge-name"
            aria-label="New merged column name"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
      </div>
      <div className="clean-toggle-row">
        <button
          type="button"
          role="switch"
          aria-checked={dropSource}
          className="switch"
          data-testid="clean-step-merge-drop"
          aria-label="Drop source columns after merging"
          onClick={() => onUpdate({ dropSource: !dropSource })}
        />
        <span className="clean-toggle-label">Drop source columns</span>
        <span className="clean-toggle-sub">{dropSource ? 'Source columns are excluded from the result; the new column is appended at the end' : 'Source columns are kept; the new column is appended at the end'}</span>
      </div>
      {formula ? (
        <div className="clean-formula">
          <span className="clean-formula-label">Generated expression</span>
          <code>{formula}</code>
        </div>
      ) : null}
      {error ? (
        <p className="clean-field-error" role="alert"><AlertTriangle size={12} /> {error}</p>
      ) : (
        <p className="clean-form-hint">NULLs are ignored automatically; if every source column is NULL, the result is NULL. Leave the separator blank to join values directly.</p>
      )}
    </div>
  );
}

function TrimForm({ step, columns, onUpdate }: FormProps<TrimStep>) {
  const selected = step.columns ?? [];
  const textColumns = columns.filter((column) => isStringColumnType(column.type));
  const autoNames = textColumns.map((column) => column.name);
  const nonTextSelected = selected.filter((name) => {
    const meta = columns.find((column) => column.name === name);
    return Boolean(meta && !isStringColumnType(meta.type));
  });
  const missingSelected = selected.filter((name) => !columns.some((column) => column.name === name));
  return (
    <div className="clean-form">
      <div className="field clean-field clean-field--full">
        <span className="field-label">Columns to trim <em className="clean-field-opt">Optional · Leave blank for all current text columns</em></span>
        <ColumnMultiPicker
          options={columns}
          selected={selected}
          onChange={(next) => onUpdate({ columns: next })}
          ariaLabel="Select columns to trim"
          pickerTestId="clean-step-column-picker"
          triggerLabel="Select columns to trim"
          autoFocusTrigger
        />
      </div>
      {selected.length === 0 ? (
        textColumns.length > 0 ? (
          <div className="clean-trim-preview">
            <span className="clean-inline-label">Will trim {textColumns.length} text {textColumns.length === 1 ? 'column' : 'columns'}</span>
            {autoNames.slice(0, 6).map((name) => (
              <span key={name} className="clean-mini-chip">{name}</span>
            ))}
            {autoNames.length > 6 ? <span className="clean-mini-more">+{autoNames.length - 6}</span> : null}
          </div>
        ) : (
          <p className="clean-field-error"><AlertTriangle size={12} /> There are no text columns. You can select non-text columns manually; they are CAST to VARCHAR before TRIM.</p>
        )
      ) : (
        <div className="clean-trim-preview">
          <span className="clean-inline-label">Will trim {selected.length - missingSelected.length} {selected.length - missingSelected.length === 1 ? 'column' : 'columns'}</span>
          {selected.slice(0, 6).map((name) => (
            <span key={name} className={'clean-mini-chip' + (columns.some((column) => column.name === name) ? '' : ' is-missing')}>{name}</span>
          ))}
          {selected.length > 6 ? <span className="clean-mini-more">+{selected.length - 6}</span> : null}
        </div>
      )}
      <p className="clean-form-hint">
        Uses <code>TRIM(col)</code> to remove leading and trailing whitespace. Non-text columns selected explicitly are <code>CAST</code> to VARCHAR first, and their type becomes VARCHAR afterward.
        {nonTextSelected.length > 0 ? ' Will become text: ' + nonTextSelected.slice(0, 3).join(', ') + (nonTextSelected.length > 3 ? ' and ' + (nonTextSelected.length - 3) + ' more' : '') + '.' : ''}
        {missingSelected.length > 0 ? ' ' + missingSelected.length + ' selected ' + (missingSelected.length === 1 ? 'column no longer exists' : 'columns no longer exist') + ' and will be ignored.' : ''}
      </p>
    </div>
  );
}

// ── Step body & card ─────────────────────────────────────────────────────────

interface StepBodyProps {
  bodyId: string;
  step: PipelineStep;
  index: number;
  status: StepAnalysis;
  focusTarget: { id: string; nonce: number } | null;
  onUpdate: (id: string, patch: Partial<PipelineStep>) => void;
  onRemove: (id: string) => void;
  onDetectEmpty: (step: PipelineStep, index: number) => void;
  probing: boolean;
  engineReady: boolean;
}

function StepBody({ bodyId, step, index, status, focusTarget, onUpdate, onRemove, onDetectEmpty, probing, engineReady }: StepBodyProps) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!focusTarget || focusTarget.id !== step.id) return;
    const root = bodyRef.current;
    if (!root) return;
    const target = root.querySelector<HTMLElement>('[data-autofocus="true"]');
    if (!target) return;
    target.focus({ preventScroll: true });
    if (target instanceof HTMLInputElement && target.dataset.selectOnFocus === 'true') target.select();
    target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [focusTarget, step.id]);

  const columns = status.inputColumns;
  const update = (patch: Partial<PipelineStep>) => onUpdate(step.id, patch);
  const disabled = Boolean(step.disabled);
  let form: ReactNode = null;
  switch (step.type) {
    case 'filter':
      form = <FilterForm step={step} columns={columns} onUpdate={update} />;
      break;
    case 'removeEmptyRows':
      form = <RemoveEmptyRowsForm step={step} columns={columns} onUpdate={update} />;
      break;
    case 'deduplicate':
      form = <DeduplicateForm step={step} columns={columns} onUpdate={update} />;
      break;
    case 'renameColumn':
      form = <RenameForm step={step} columns={columns} onUpdate={update} />;
      break;
    case 'castColumn':
      form = <CastForm step={step} columns={columns} onUpdate={update} />;
      break;
    case 'dropColumns':
      form = <DropColumnsForm step={step} columns={columns} onUpdate={update} />;
      break;
    case 'removeEmptyColumns':
      form = (
        <RemoveEmptyColumnsForm
          step={step}
          columns={columns}
          onUpdate={update}
          probing={probing}
          engineReady={engineReady}
          onDetectEmpty={() => onDetectEmpty(step, index)}
        />
      );
      break;
    case 'splitColumn':
      form = <SplitForm step={step} columns={columns} onUpdate={update} />;
      break;
    case 'mergeColumns':
      form = <MergeForm step={step} columns={columns} onUpdate={update} />;
      break;
    case 'trim':
      form = <TrimForm step={step} columns={columns} onUpdate={update} />;
      break;
    default:
      form = null;
  }

  return (
    <div className="clean-step-body" id={bodyId} ref={bodyRef}>
      {disabled ? (
        <div className="clean-step-alert is-muted">
          <Info size={14} />
          <div><strong>Disabled</strong><span>This step is excluded from SQL generation and results. Use the switch in the top-right to enable it again.</span></div>
        </div>
      ) : !status.applied ? (
        <div className="clean-step-alert">
          <AlertTriangle size={14} />
          <div>
            <strong>{status.complete ? 'Not applied yet — skipped in SQL' : 'Needs input — skipped in SQL'}</strong>
            <span>{status.reason ?? (status.complete ? 'There are no usable columns in the current data.' : 'Fill in the required fields for this step.')}</span>
          </div>
        </div>
      ) : null}
      {!disabled ? form : null}
      <div className="clean-step-foot">
        <span className="clean-step-foot-note">Step {index + 1} · {disabled ? 'Disabled' : status.applied ? 'Applied · ' + status.outputColumns.length + ' ' + (status.outputColumns.length === 1 ? 'column' : 'columns') + ' out' : 'Not applied'}</span>
        <button type="button" className="clean-linkbtn clean-step-remove-link" onClick={() => onRemove(step.id)}>
          <Trash2 size={12} /> Remove this step
        </button>
      </div>
    </div>
  );
}

export interface StepListProps {
  steps: PipelineStep[];
  analysis: PipelineAnalysis;
  expandedId: string | null;
  focusTarget: { id: string; nonce: number } | null;
  probingStepId: string | null;
  engineReady: boolean;
  onExpand: (id: string | null) => void;
  onUpdate: (id: string, patch: Partial<PipelineStep>) => void;
  onRemove: (id: string) => void;
  onMove: (id: string, direction: 'up' | 'down') => void;
  onToggle: (id: string) => void;
  onDetectEmpty: (step: PipelineStep, index: number) => void;
}

interface StepCardProps extends Omit<StepListProps, 'steps' | 'analysis'> {
  step: PipelineStep;
  index: number;
  total: number;
  status: StepAnalysis;
}

function StepCard({
  step, index, total, status, expandedId, focusTarget, probingStepId, engineReady,
  onExpand, onUpdate, onRemove, onMove, onToggle, onDetectEmpty,
}: StepCardProps) {
  const expanded = expandedId === step.id;
  const disabled = Boolean(step.disabled);
  const Icon = STEP_ICONS[step.type] ?? ListFilter;
  const bodyId = useId();
  const summary = status.summary || stepSummary(step);
  const toggleExpand = () => onExpand(expanded ? null : step.id);
  const pillClass = disabled ? 'is-disabled' : status.applied ? 'is-applied' : !status.complete ? 'is-pending' : 'is-stale';
  const pillLabel = disabled ? 'Disabled' : status.applied ? 'Applied' : !status.complete ? 'Needs input' : 'Not applied';
  const state = disabled ? 'disabled' : status.applied ? 'applied' : status.complete ? 'stale' : 'incomplete';
  return (
    <li
      className={'clean-step' + (expanded ? ' is-expanded' : '') + (disabled ? ' is-disabled' : '') + (!disabled && !status.applied ? ' is-skipped' : '')}
      data-testid="clean-step"
      data-step-type={step.type}
      data-step-id={step.id}
      data-step-status={state}
    >
      <div className="clean-step-head" onClick={toggleExpand}>
        <button
          type="button"
          className="clean-step-main"
          aria-expanded={expanded}
          aria-controls={bodyId}
          data-testid="clean-step-expand"
          onClick={(event) => {
            event.stopPropagation();
            toggleExpand();
          }}
        >
          <span className="clean-step-index" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
          <span className="clean-step-icon" aria-hidden="true"><Icon size={17} strokeWidth={1.9} /></span>
          <span className="clean-step-text">
            <span className="clean-step-title-row">
              <span className="clean-step-title">{stepTitle(step)}</span>
              <span className={'clean-status ' + pillClass}><i />{pillLabel}</span>
            </span>
            <span className="clean-step-summary" title={summary}>{summary}</span>
            {!expanded && !disabled && !status.applied ? (
              <span className="clean-step-skip">
                <AlertTriangle size={11} /> {status.complete ? 'Not applied yet — skipped in SQL' : 'Needs input — skipped in SQL'}{status.reason ? ' · ' + status.reason : ''}
              </span>
            ) : null}
          </span>
          <ChevronDown size={15} className="clean-step-chevron" aria-hidden="true" />
        </button>
        <div className="clean-step-actions" onClick={(event) => event.stopPropagation()}>
          <button
            type="button"
            role="switch"
            aria-checked={!disabled}
            className="switch clean-step-switch"
            data-testid="clean-step-toggle"
            aria-label={(disabled ? 'Enable' : 'Disable') + ' step: ' + stepTitle(step)}
            title={disabled ? 'Enable step' : 'Disable step'}
            onClick={() => onToggle(step.id)}
          />
          <button
            type="button"
            className="icon-btn clean-step-iconbtn"
            data-testid="clean-step-up"
            aria-label="Move step up"
            title="Move up"
            disabled={index === 0}
            onClick={() => onMove(step.id, 'up')}
          >
            <ArrowUp size={15} />
          </button>
          <button
            type="button"
            className="icon-btn clean-step-iconbtn"
            data-testid="clean-step-down"
            aria-label="Move step down"
            title="Move down"
            disabled={index === total - 1}
            onClick={() => onMove(step.id, 'down')}
          >
            <ArrowDown size={15} />
          </button>
          <button
            type="button"
            className="icon-btn clean-step-iconbtn clean-step-del"
            data-testid="clean-step-remove"
            aria-label="Remove step"
            title="Remove step"
            onClick={() => onRemove(step.id)}
          >
            <Trash2 size={15} />
          </button>
        </div>
      </div>
      {expanded ? (
        <StepBody
          bodyId={bodyId}
          step={step}
          index={index}
          status={status}
          focusTarget={focusTarget}
          onUpdate={onUpdate}
          onRemove={onRemove}
          onDetectEmpty={onDetectEmpty}
          probing={probingStepId === step.id}
          engineReady={engineReady}
        />
      ) : null}
    </li>
  );
}

export function StepList(props: StepListProps) {
  const { steps, analysis } = props;
  return (
    <ul className="clean-steps" aria-label="Cleaning steps">
      {steps.map((step, index) => (
        <StepCard
          key={step.id}
          step={step}
          index={index}
          total={steps.length}
          status={analysis.steps[index]}
          expandedId={props.expandedId}
          focusTarget={props.focusTarget}
          probingStepId={props.probingStepId}
          engineReady={props.engineReady}
          onExpand={props.onExpand}
          onUpdate={props.onUpdate}
          onRemove={props.onRemove}
          onMove={props.onMove}
          onToggle={props.onToggle}
          onDetectEmpty={props.onDetectEmpty}
        />
      ))}
    </ul>
  );
}

export default StepList;
