import { useEffect, useRef } from 'react';
import { EditorState } from '@codemirror/state';
import type { Range } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { PostgreSQL, sql } from '@codemirror/lang-sql';

export interface SqlCodeEditorProps {
  value: string;
  onChange: (next: string) => void;
  onApply: (currentText: string) => void;
  ariaLabel?: string;
}

const KEYWORDS = new Set<string>([
  'SELECT', 'FROM', 'WHERE', 'WITH', 'AS', 'AND', 'OR', 'NOT', 'IS', 'NULL', 'IN', 'BETWEEN', 'LIKE', 'ILIKE',
  'ESCAPE', 'CAST', 'TRY_CAST', 'DISTINCT', 'QUALIFY', 'OVER', 'PARTITION', 'BY', 'ORDER', 'ASC', 'DESC',
  'NULLS', 'LAST', 'FIRST', 'EXCLUDE', 'REPLACE', 'RENAME', 'TRUE', 'FALSE', 'CASE', 'WHEN', 'THEN', 'ELSE',
  'END', 'LIMIT', 'OFFSET', 'ON', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'OUTER', 'GROUP', 'HAVING', 'UNION', 'ALL',
  'EXISTS', 'USING', 'INTO', 'CREATE', 'TABLE', 'VALUES', 'RECURSIVE', 'COPY', 'TO', 'FORMAT',
]);

const TOKEN_PATTERN = /(--[^\n]*|\/\*[\s\S]*?\*\/)|('(?:''|[^'])*')|("(?:""|[^"])*")|(\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|([A-Za-z_][A-Za-z0-9_]*)|(<>|<=|>=|!=|\|\||[=<>+\-*/%,.();:])/g;

const MARK_COMMENT = Decoration.mark({ class: 'clean-sql-tok-comment' });
const MARK_STRING = Decoration.mark({ class: 'clean-sql-tok-string' });
const MARK_IDENT = Decoration.mark({ class: 'clean-sql-tok-ident' });
const MARK_NUMBER = Decoration.mark({ class: 'clean-sql-tok-number' });
const MARK_KEYWORD = Decoration.mark({ class: 'clean-sql-tok-keyword' });
const MARK_FUNCTION = Decoration.mark({ class: 'clean-sql-tok-function' });
const MARK_OPERATOR = Decoration.mark({ class: 'clean-sql-tok-operator' });

/**
 * A small, dependency-free SQL tokenizer that decorates comments, strings, quoted
 * identifiers, numbers, keywords, functions and operators. (@codemirror/language,
 * which ships syntaxHighlighting, is not a direct dependency of this project.)
 */
function buildSqlDecorations(text: string): DecorationSet {
  const ranges: Array<Range<Decoration>> = [];
  TOKEN_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null = TOKEN_PATTERN.exec(text);
  while (match !== null) {
    const token = match[0];
    const from = match.index;
    const to = from + token.length;
    if (token.length > 0) {
      if (match[1]) ranges.push(MARK_COMMENT.range(from, to));
      else if (match[2]) ranges.push(MARK_STRING.range(from, to));
      else if (match[3]) ranges.push(MARK_IDENT.range(from, to));
      else if (match[4]) ranges.push(MARK_NUMBER.range(from, to));
      else if (match[5]) {
        const upper = token.toUpperCase();
        if (KEYWORDS.has(upper)) {
          ranges.push(MARK_KEYWORD.range(from, to));
        } else {
          let cursor = to;
          while (cursor < text.length && (text[cursor] === ' ' || text[cursor] === '\t')) cursor += 1;
          if (text[cursor] === '(') ranges.push(MARK_FUNCTION.range(from, to));
        }
      } else if (match[6]) ranges.push(MARK_OPERATOR.range(from, to));
    }
    match = TOKEN_PATTERN.exec(text);
  }
  return Decoration.set(ranges, true);
}

const sqlHighlighter = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildSqlDecorations(view.state.doc.toString());
    }

    update(update: ViewUpdate) {
      if (update.docChanged) this.decorations = buildSqlDecorations(update.state.doc.toString());
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

const editorTheme = EditorView.theme(
  {
    '&': { color: '#eef2e4', backgroundColor: '#0c2a21', fontSize: '12px' },
    '.cm-scroller': {
      fontFamily: "'JetBrains Mono Variable', 'Cascadia Code', Consolas, 'Liberation Mono', monospace",
      lineHeight: '1.68',
      overflow: 'auto',
    },
    '.cm-content': { padding: '12px 0', caretColor: '#d8f26d' },
    '.cm-gutters': {
      backgroundColor: '#0a241d',
      color: '#607f72',
      border: 'none',
      borderRight: '1px solid rgba(216, 242, 109, 0.1)',
    },
    '.cm-lineNumbers .cm-gutterElement': { padding: '0 10px 0 12px', minWidth: '34px', fontSize: '10.5px' },
    '.cm-activeLine': { backgroundColor: 'rgba(216, 242, 109, 0.055)' },
    '.cm-activeLineGutter': { backgroundColor: 'rgba(216, 242, 109, 0.07)', color: '#d8f26d' },
    '&.cm-focused': { outline: 'none' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
      backgroundColor: 'rgba(216, 242, 109, 0.22)',
    },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#d8f26d', borderLeftWidth: '2px' },
  },
  { dark: true },
);

export function SqlCodeEditor({ value, onChange, onApply, ariaLabel }: SqlCodeEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const initialValueRef = useRef(value);
  const onChangeRef = useRef(onChange);
  const onApplyRef = useRef(onApply);
  onChangeRef.current = onChange;
  onApplyRef.current = onApply;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: initialValueRef.current,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          drawSelection(),
          history(),
          sql({ dialect: PostgreSQL }),
          sqlHighlighter,
          EditorView.lineWrapping,
          editorTheme,
          keymap.of([
            {
              key: 'Mod-Enter',
              run: (editorView) => {
                onApplyRef.current(editorView.state.doc.toString());
                return true;
              },
            },
            ...defaultKeymap,
            ...historyKeymap,
            indentWithTab,
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString());
          }),
          EditorView.contentAttributes.of({
            'aria-label': ariaLabel ?? 'SQL editor',
            'data-testid': 'clean-sql-input',
            spellcheck: 'false',
            autocapitalize: 'off',
            autocomplete: 'off',
          }),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      viewRef.current = null;
      view.destroy();
    };
  }, [ariaLabel]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
    });
  }, [value]);

  return <div className="clean-sql-editor" ref={hostRef} data-testid="clean-sql-editor" />;
}

export default SqlCodeEditor;
