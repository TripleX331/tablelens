import { useEffect } from 'react';
import type { QueryEngine } from '../engine/types';
import { selectEffectiveSql, useAppStore } from '../store/useAppStore';
import { errorMessage } from '../lib/id';

export function cleanQueryError(error: unknown): string {
  let msg = errorMessage(error);
  // DuckDB worker errors carry minified stack frames; keep the actionable SQL message.
  const frameIdx = msg.search(/\n\s+at /);
  if (frameIdx > 0) msg = msg.slice(0, frameIdx);
  msg = msg.replace(/^Error:\s*/, '');
  return msg.length > 1600 ? msg.slice(0, 1600) + '…' : msg;
}

/**
 * Single source of truth for result metadata. Subscribes to the effective SQL
 * (pipeline + quick filters + sort, or the manual SQL override), debounces, and
 * resolves columns + row count. Every query carries a monotonically increasing
 * version so stale completions can never overwrite newer results.
 */
export function useQueryCoordinator(engine: QueryEngine, ready: boolean) {
  const sql = useAppStore(selectEffectiveSql);
  const datasetId = useAppStore((s) => s.dataset?.id ?? '');
  const nonce = useAppStore((s) => s.queryNonce);
  const beginQuery = useAppStore((s) => s.beginQuery);
  const completeQuery = useAppStore((s) => s.completeQuery);
  const failQuery = useAppStore((s) => s.failQuery);

  useEffect(() => {
    if (!ready || !datasetId || !sql) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      if (cancelled) return;
      const version = beginQuery(sql);
      try {
        const columns = await engine.getColumns(sql);
        const count = await engine.countRows(sql);
        if (cancelled) return;
        completeQuery(version, {
          columns,
          rowCount: count.count,
          elapsedMs: Math.max(count.elapsedMs, 0),
        });
      } catch (err) {
        if (cancelled) return;
        failQuery(version, cleanQueryError(err));
      }
    }, 140);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [engine, ready, datasetId, sql, nonce, beginQuery, completeQuery, failQuery]);
}

export function useResultTick(): number {
  return useAppStore((s) => s.result.version);
}