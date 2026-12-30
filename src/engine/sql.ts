// SQL safety, quoting and error helpers for the TableLens engine.
// Every user-supplied SQL string is stripped of trailing semicolons, checked to be a
// single statement, and then wrapped in a read-only subquery by the engine.

export class CancelledError extends Error {
  readonly code = 'TL_CANCELLED';
  constructor(message = 'Operation cancelled') {
    super(message);
    this.name = 'CancelledError';
  }
}

export function isCancelledError(error: unknown): boolean {
  if (error instanceof CancelledError) return true;
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'TL_CANCELLED';
}

export function isCancelledMessage(message: string): boolean {
  return /query was cancel+ed|query was interrupted|INTERRUPT Error|interrupted by user|operation cancelled|操作已取消/i.test(message);
}

/** Human-readable message from any thrown value, without worker stack frames or DuckDB SQL snippets. */
export function rawErrorMessage(error: unknown): string {
  let msg: string;
  if (error instanceof Error) msg = error.message || String(error);
  else if (typeof error === 'string') msg = error;
  else {
    const maybe = error as { message?: unknown } | null;
    msg = typeof maybe?.message === 'string' ? maybe.message : String(error ?? 'Unknown error');
  }
  msg = msg.replace(/\r\n/g, '\n');
  const lines = msg.split('\n');
  const kept: string[] = [];
  for (const line of lines) {
    if (/^\s+at\s/.test(line)) break;
    kept.push(line);
  }
  msg = kept.join('\n').trim();
  msg = msg.replace(/^Error:\s*/i, '');
  // Drop DuckDB's SQL snippet (keeps the actual error explanation only).
  const snippetIdx = msg.search(/\n\s*LINE \d+:/);
  if (snippetIdx >= 0) msg = msg.slice(0, snippetIdx).trim();
  return msg || 'Unknown error';
}

export function isOutOfMemoryMessage(message: string): boolean {
  return /Out of Memory|OOM|Cannot allocate memory|memory allocation|failed to allocate/i.test(message);
}

/** Convert a DuckDB/worker error into a user-facing Error. Cancellation becomes CancelledError. */
export function translateQueryError(error: unknown): Error {
  if (isCancelledError(error)) return error as Error;
  const msg = rawErrorMessage(error);
  if (isCancelledMessage(msg)) return new CancelledError();
  let friendly = msg;
  if (/Table with name .* does not exist|Table .* does not exist/i.test(msg)) {
    friendly =
      'The data table does not exist or was lost. In memory mode, reloading the page or cancelling a running operation can clear the data; the table name in your SQL may also be wrong. Check the SQL or re-import the file.\nOriginal error: ' +
      msg;
  } else if (/Referenced column .* not found|Column .* not found/i.test(msg)) {
    friendly = 'The column does not exist. Check the column name and try again.\nOriginal error: ' + msg;
  } else if (isOutOfMemoryMessage(msg)) {
    friendly = 'The browser ran out of memory. Reduce the amount of data processed at once, close other tabs, or switch to a columnar format such as Parquet and try again.\nOriginal error: ' + msg;
  }
  return friendly === msg && error instanceof Error ? error : new Error(friendly);
}

export function quoteIdent(name: string): string {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

export function quoteLiteral(value: string): string {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

/** Validate an unquoted DuckDB identifier supplied by the caller (rawTable / rejectedTable). */
export function assertSafeIdentifier(value: string, label = 'Table name'): string {
  const name = typeof value === 'string' ? value : String(value ?? '');
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(
      label + ' “' + (name || 'empty') + '” is invalid: use only ASCII letters, digits and underscores, and start with a letter or underscore.',
    );
  }
  return name;
}

interface SqlStructure {
  semicolons: number[];
  hasCode: boolean;
}

/**
 * Scan SQL while skipping string literals, quoted identifiers, dollar-quoted strings and comments.
 * Reports top-level semicolons and whether any executable code exists outside comments/whitespace.
 */
function scanSqlStructure(sql: string): SqlStructure {
  const semicolons: number[] = [];
  let hasCode = false;
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const ch = sql[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
      i++;
      continue;
    }
    // -- line comment
    if (ch === '-' && sql[i + 1] === '-') {
      i += 2;
      while (i < n && sql[i] !== '\n' && sql[i] !== '\r') i++;
      continue;
    }
    // /* block comment */ (nested)
    if (ch === '/' && sql[i + 1] === '*') {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      continue;
    }
    if (ch === ';') {
      semicolons.push(i);
      i++;
      continue;
    }
    hasCode = true;
    // Single quoted string. E'...' strings support backslash escapes; standard strings use '' only.
    if (ch === "'") {
      const prev = i > 0 ? sql[i - 1] : '';
      const prev2 = i > 1 ? sql[i - 2] : '';
      const escapeString = (prev === 'E' || prev === 'e') && !(i >= 2 && /[A-Za-z0-9_]/.test(prev2));
      i++;
      while (i < n) {
        const c = sql[i];
        if (escapeString && c === '\\') {
          i += 2;
          continue;
        }
        if (c === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    // Double quoted identifier
    if (ch === '"') {
      i++;
      while (i < n) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    // Dollar-quoted string: $$...$$ or $tag$...$tag$
    if (ch === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        const end = sql.indexOf(tag, i + tag.length);
        if (end >= 0) {
          i = end + tag.length;
          continue;
        }
        i = n;
        continue;
      }
    }
    i++;
  }
  return { semicolons, hasCode };
}

/**
 * Validate and normalize a user SQL string for read-only execution:
 *  - only ONE statement is allowed (no semicolon followed by more SQL);
 *  - trailing semicolons / comments are removed;
 *  - the caller can safely wrap the result in a subquery.
 */
export function sanitizeReadOnlySql(sql: string): string {
  if (typeof sql !== 'string') throw new Error('SQL must be a non-empty string.');
  const trimmed = sql.trim();
  if (!trimmed) throw new Error('SQL cannot be empty.');
  const { semicolons, hasCode } = scanSqlStructure(trimmed);
  if (!hasCode) throw new Error('SQL cannot be empty (it contains only comments or semicolons).');
  if (semicolons.length > 0) {
    for (const pos of semicolons) {
      const rest = trimmed.slice(pos + 1);
      if (scanSqlStructure(rest).hasCode) {
        throw new Error('Only a single read-only query is supported: multiple statements or extra content after a semicolon were detected. Remove the extra statements and try again.');
      }
    }
    return trimmed.slice(0, semicolons[0]).trim();
  }
  return trimmed;
}

/** Wrap a sanitized user query in a subquery. Newlines protect against trailing line comments. */
export function wrapReadOnlySql(cleanSql: string, suffix = ''): string {
  return 'SELECT * FROM (\n' + cleanSql + '\n) AS __tl_sub' + suffix;
}

export function describeQuerySql(cleanSql: string): string {
  return 'DESCRIBE ' + wrapReadOnlySql(cleanSql);
}
