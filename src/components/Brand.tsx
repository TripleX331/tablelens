import type { CSSProperties } from 'react';
import '../styles/brand.css';

export function BrandMark({ size = 40, inverse = false }: { size?: number; inverse?: boolean }) {
  const bg = inverse ? 'var(--lime)' : 'var(--forest)';
  const ink = inverse ? 'var(--forest-3)' : 'var(--lime)';
  return (
    <svg
      className="brand-mark"
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
    >
      <rect x="1" y="1" width="46" height="46" rx="13" fill={bg} />
      <rect x="1" y="1" width="46" height="46" rx="13" stroke={inverse ? 'rgba(20,58,46,0.12)' : 'rgba(216,242,109,0.18)'} strokeWidth="1" />
      <rect x="10" y="11" width="8" height="8" rx="2.4" fill={ink} />
      <rect x="22" y="11" width="16" height="8" rx="2.4" fill={inverse ? 'var(--forest)' : '#f4f1e7'} opacity={inverse ? 0.9 : 0.92} />
      <rect x="10" y="23" width="20" height="5" rx="2.2" fill={ink} opacity="0.9" />
      <rect x="10" y="32" width="12" height="5" rx="2.2" fill={inverse ? 'var(--forest)' : '#f4f1e7'} opacity="0.65" />
      <circle cx="36.5" cy="33.5" r="4.2" fill="var(--coral)" />
      <circle cx="36.5" cy="33.5" r="1.5" fill={inverse ? 'var(--lime)' : '#fff7ee'} />
    </svg>
  );
}

interface BrandProps {
  size?: number;
  tone?: 'light' | 'dark';
  tagline?: string | false;
  inverseMark?: boolean;
  style?: CSSProperties;
}

export function Brand({ size = 38, tone = 'light', tagline = 'Local-first data workbench', inverseMark = false, style }: BrandProps) {
  return (
    <span className={'brand brand--' + tone} style={style}>
      <BrandMark size={size} inverse={inverseMark} />
      <span className="brand-text">
        <span className="brand-name-row">
          <span className="brand-cn">Table</span>
          <span className="brand-en">Lens</span>
        </span>
        {tagline !== false ? <span className="brand-tag">{tagline}</span> : null}
      </span>
    </span>
  );
}
