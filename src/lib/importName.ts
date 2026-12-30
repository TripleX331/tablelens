import { stripExtension, wildcardToRegExp } from './fileMeta';

/** Derive a human-friendly dataset name from a wildcard rule (or the first file). */
export function deriveDatasetName(pattern: string, files: File[]): string {
  const raw = (pattern || '').trim();
  const first = files[0]?.name ?? '';
  if (!raw || !/[*?]/.test(raw)) {
    const stem = stripExtension(raw || first);
    return stem || 'Untitled data';
  }
  if (raw === '*' || raw === '*.*') {
    return stripExtension(first) + (files.length > 1 ? ' (' + files.length + ' files)' : '') || 'Untitled data';
  }
  let base = raw.replace(/\.[^.]+$/, '');
  base = base.replace(/[*?]+/g, '').replace(/[_\-\s]+$/g, '').replace(/^[_\-\s]+/g, '').trim();
  if (base) return base;
  return stripExtension(first) || 'Untitled data';
}

/** Count files matching a wildcard; empty pattern means all. */
export function matchFilesByPattern(files: File[], pattern: string): File[] {
  const p = pattern.trim();
  if (!p) return files;
  const re = wildcardToRegExp(p);
  return files.filter((f) => re.test(f.name));
}

export function dedupeFiles(files: File[]): File[] {
  const seen = new Set<string>();
  const out: File[] = [];
  for (const f of files) {
    const key = [f.name, f.size, f.lastModified].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
  }
  return out;
}
