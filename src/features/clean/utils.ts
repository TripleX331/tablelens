import { useEffect } from 'react';
import type { RefObject } from 'react';

export const PREVIEW_ROWS = 50;
export const PREVIEW_DEBOUNCE_MS = 180;

/** Close a custom popover when clicking/tapping outside or pressing Escape. */
export function useOutsideClose(ref: RefObject<HTMLElement | null>, open: boolean, onClose: () => void): void {
  useEffect(() => {
    if (!open) return;
    const handlePointer = (event: MouseEvent | TouchEvent) => {
      const element = ref.current;
      if (element && event.target instanceof Node && !element.contains(event.target)) onClose();
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', handlePointer, true);
    document.addEventListener('touchstart', handlePointer, true);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handlePointer, true);
      document.removeEventListener('touchstart', handlePointer, true);
      document.removeEventListener('keydown', handleKey);
    };
  }, [ref, open, onClose]);
}

/** Turn a worker / DuckDB error into a short actionable message. */
export function formatQueryError(error: unknown): string {
  let message: string;
  if (error instanceof Error) message = error.message;
  else if (typeof error === 'string') message = error;
  else {
    try {
      message = JSON.stringify(error);
    } catch {
      message = String(error);
    }
  }
  const frameIndex = message.search(/\n\s+at /);
  if (frameIndex > 0) message = message.slice(0, frameIndex);
  message = message.replace(/^Error:\s*/, '').trim();
  if (!message) return 'Unknown error';
  return message.length > 1800 ? message.slice(0, 1800) + '…' : message;
}

/** Split a comma / Chinese-comma / newline separated list into trimmed, non-empty values. */
export function parseListInput(text: string): string[] {
  return text
    .split(/[,，\n]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** Normalize a manual SQL draft: trim and strip trailing semicolons (engine wraps SQL in a subquery). */
export function sanitizeManualSql(text: string): string {
  return text.trim().replace(/;+\s*$/, '').trim();
}

export function formatMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '—';
  if (ms < 1) return '<1 ms';
  return Math.round(ms).toLocaleString('en-US') + ' ms';
}

export function formatMsValue(ms: number): string {
  if (ms < 1) return '<1';
  return Math.round(ms).toLocaleString('en-US');
}
