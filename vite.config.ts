import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// COOP/COEP unlock SharedArrayBuffer for the optional threaded DuckDB bundle.
// The app defaults to the single-thread EH build so it also works on static
// hosts that cannot set custom response headers.
const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

// GitHub Pages project sites are served from a sub-path. The Pages workflow
// builds with VITE_BASE=/tablelens/ so assets, the DuckDB worker, the
// same-origin extension repository and sample files all resolve under it.
// Local dev, tests and the default production build keep the root base.
const base = process.env.VITE_BASE || '/';

export default defineConfig({
  base,
  plugins: [react()],
  server: { headers: isolationHeaders },
  preview: { headers: isolationHeaders },
  optimizeDeps: { exclude: ['@duckdb/duckdb-wasm'] },
  build: { target: 'es2022', chunkSizeWarningLimit: 2400 },
  test: { include: ['src/**/*.test.ts'], environment: 'node' },
});
