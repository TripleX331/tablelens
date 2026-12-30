// Windowed row cache + request scheduler for the virtual grid.
//
// Pure TypeScript (no React / DOM) so race handling can be unit-tested:
//  - chunks are 200-row aligned and fetched on demand for the visible rows
//    plus adjacent prefetch chunks,
//  - duplicate requests are suppressed (in-flight set) and concurrency is
//    capped to avoid request storms while fast-scrolling,
//  - every response is validated against a generation token, the pending
//    token, and an optional staleness guard (result.version / result.sql), so
//    late responses from a superseded query are dropped,
//  - a bounded LRU keeps memory in check for million-row traversals while
//    protecting chunks that are currently visible / prefetched / in flight,
//  - failed chunks are remembered (no automatic retry loop) until retryFailed().
import type { CellValue } from '../../engine/types';
import {
  CHUNK_SIZE,
  MAX_CACHED_CHUNKS,
  MAX_CONCURRENT_REQUESTS,
  PREFETCH_CHUNKS,
  getChunkLimit,
  getChunkOffset,
  getChunkPlan,
} from './model';

export interface WindowSourceUpdate {
  rowsChanged: boolean;
  pendingCount: number;
  error: string | null;
  cacheSize: number;
}

export interface WindowSourceOptions {
  rowCount: number;
  fetchWindow: (offset: number, limit: number) => Promise<CellValue[][]>;
  isStale?: () => boolean;
  onUpdate?: (update: WindowSourceUpdate) => void;
  chunkSize?: number;
  maxConcurrent?: number;
  maxCacheChunks?: number;
  prefetchChunks?: number;
}

function describeError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  if (error && typeof error === 'object') {
    const record = error as { message?: unknown; error?: unknown };
    if (typeof record.message === 'string' && record.message) return record.message;
    if (typeof record.error === 'string' && record.error) return record.error;
    try {
      return JSON.stringify(error);
    } catch {
      /* fall through */
    }
  }
  return 'Failed to load data window';
}

export class WindowSource {
  private readonly rowCount: number;
  private readonly chunkSize: number;
  private readonly maxConcurrent: number;
  private readonly maxCacheChunks: number;
  private readonly prefetchChunks: number;
  private readonly fetchWindow: (offset: number, limit: number) => Promise<CellValue[][]>;
  private readonly isStale: (() => boolean) | undefined;
  private readonly onUpdate: ((update: WindowSourceUpdate) => void) | undefined;

  /** offset -> rows (Map order doubles as LRU order: oldest first). */
  private readonly cache = new Map<number, CellValue[][]>();
  /** offset -> request token. */
  private readonly pending = new Map<number, number>();
  private readonly failed = new Set<number>();
  private tokenSeq = 0;
  private generation = 0;
  private alive = false;
  private visibleFirst = 0;
  private visibleLast = -1;
  private lastError: string | null = null;

  constructor(options: WindowSourceOptions) {
    this.rowCount = Math.max(0, Math.floor(Number.isFinite(options.rowCount) ? options.rowCount : 0));
    this.chunkSize = Math.max(1, Math.floor(options.chunkSize ?? CHUNK_SIZE));
    this.maxConcurrent = Math.max(1, Math.floor(options.maxConcurrent ?? MAX_CONCURRENT_REQUESTS));
    this.maxCacheChunks = Math.max(1, Math.floor(options.maxCacheChunks ?? MAX_CACHED_CHUNKS));
    this.prefetchChunks = Math.max(0, Math.floor(options.prefetchChunks ?? PREFETCH_CHUNKS));
    this.fetchWindow = options.fetchWindow;
    this.isStale = options.isStale;
    this.onUpdate = options.onUpdate;
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  /** Mark the source live. Safe to call again after dispose() (StrictMode). */
  start(): void {
    this.generation += 1;
    this.alive = true;
    this.pending.clear();
    this.emit(false);
    if (this.visibleLast >= 0) this.pump();
  }

  /** Invalidate everything in flight; late responses are ignored from now on. */
  dispose(): void {
    this.alive = false;
    this.generation += 1;
    this.pending.clear();
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  get cacheSize(): number {
    return this.cache.size;
  }

  get failedCount(): number {
    return this.failed.size;
  }

  get error(): string | null {
    return this.lastError;
  }

  getRow(absRow: number): CellValue[] | undefined {
    if (!Number.isFinite(absRow) || absRow < 0 || absRow >= this.rowCount) return undefined;
    const offset = Math.floor(absRow / this.chunkSize) * this.chunkSize;
    const rows = this.cache.get(offset);
    if (!rows) return undefined;
    const local = absRow - offset;
    return local >= 0 && local < rows.length ? rows[local] : undefined;
  }

  /** Report the absolute (1-based-agnostic) first/last visible row, 0-based. */
  setViewport(firstAbs: number, lastAbs: number): void {
    if (this.rowCount <= 0) {
      this.visibleFirst = 0;
      this.visibleLast = -1;
      return;
    }
    const first = Math.max(0, Math.min(Math.floor(Number.isFinite(firstAbs) ? firstAbs : 0), this.rowCount - 1));
    const last = Math.max(first, Math.min(Math.floor(Number.isFinite(lastAbs) ? lastAbs : first), this.rowCount - 1));
    this.visibleFirst = first;
    this.visibleLast = last;
    if (!this.alive) return;
    this.pump();
  }

  /** Clear failure markers and try the desired chunks again. */
  retryFailed(): void {
    if (!this.alive) return;
    this.failed.clear();
    this.lastError = null;
    this.emit(false);
    this.pump();
  }

  // ── Scheduling ────────────────────────────────────────────────────────────

  private desired(): { visible: number[]; prefetch: number[] } {
    if (this.visibleLast < 0 || this.rowCount <= 0) return { visible: [], prefetch: [] };
    const plan = getChunkPlan(this.rowCount, this.visibleFirst, this.visibleLast, this.prefetchChunks, this.chunkSize);
    return {
      visible: plan.visibleChunks.map((index) => getChunkOffset(index, this.chunkSize)),
      prefetch: plan.prefetchChunks.map((index) => getChunkOffset(index, this.chunkSize)),
    };
  }

  private pump(): void {
    if (!this.alive || this.rowCount <= 0) return;
    const { visible, prefetch } = this.desired();
    let budget = this.maxConcurrent - this.pending.size;
    for (const offset of [...visible, ...prefetch]) {
      if (budget <= 0) break;
      if (this.cache.has(offset) || this.pending.has(offset) || this.failed.has(offset)) continue;
      this.request(offset);
      budget -= 1;
    }
    this.evict([...visible, ...prefetch]);
  }

  private request(offset: number): void {
    const limit = getChunkLimit(this.rowCount, offset, this.chunkSize);
    if (limit <= 0) return;
    const token = ++this.tokenSeq;
    const generation = this.generation;
    this.pending.set(offset, token);
    this.emit(false);
    let promise: Promise<CellValue[][]>;
    try {
      promise = this.fetchWindow(offset, limit);
    } catch (error) {
      this.handleFailure(offset, token, generation, error);
      return;
    }
    Promise.resolve(promise).then(
      (rows) => this.handleSuccess(offset, token, generation, rows),
      (error) => this.handleFailure(offset, token, generation, error),
    );
  }

  private isCurrent(offset: number, token: number, generation: number): boolean {
    if (!this.alive || generation !== this.generation) return false;
    if (this.pending.get(offset) !== token) return false;
    if (this.isStale?.()) return false;
    return true;
  }

  private handleSuccess(offset: number, token: number, generation: number, rows: CellValue[][]): void {
    if (!this.isCurrent(offset, token, generation)) return;
    this.pending.delete(offset);
    this.failed.delete(offset);
    const normalized = Array.isArray(rows) ? rows.slice(0, this.chunkSize) : [];
    // Re-insert so Map order reflects recency for LRU eviction.
    this.cache.delete(offset);
    this.cache.set(offset, normalized);
    if (this.failed.size === 0) this.lastError = null;
    this.evict();
    this.emit(true);
    this.pump();
  }

  private handleFailure(offset: number, token: number, generation: number, error: unknown): void {
    if (!this.isCurrent(offset, token, generation)) return;
    this.pending.delete(offset);
    this.failed.add(offset);
    this.lastError = describeError(error);
    this.emit(false);
    // Fill the freed concurrency slot with other wanted chunks (failed ones are skipped).
    this.pump();
  }

  private evict(protectOffsets?: number[]): void {
    if (this.cache.size <= this.maxCacheChunks) return;
    const protect = new Set<number>(protectOffsets ?? []);
    if (!protectOffsets) {
      const { visible, prefetch } = this.desired();
      for (const offset of visible) protect.add(offset);
      for (const offset of prefetch) protect.add(offset);
    }
    for (const offset of this.pending.keys()) protect.add(offset);
    // Map iterates in insertion/recency order; drop the oldest unprotected chunks.
    for (const offset of this.cache.keys()) {
      if (this.cache.size <= this.maxCacheChunks) break;
      if (protect.has(offset)) continue;
      this.cache.delete(offset);
    }
  }

  private emit(rowsChanged: boolean): void {
    if (!this.onUpdate) return;
    this.onUpdate({
      rowsChanged,
      pendingCount: this.pending.size,
      error: this.lastError,
      cacheSize: this.cache.size,
    });
  }
}
