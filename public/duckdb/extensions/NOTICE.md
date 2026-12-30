# Bundled DuckDB extensions

TableLens serves these DuckDB-Wasm extensions from the same origin so that Excel,
JSON/JSONL and Parquet support work without any third-party network request:

- `v1.5.5/wasm_eh/excel.duckdb_extension.wasm`
- `v1.5.5/wasm_eh/json.duckdb_extension.wasm`
- `v1.5.5/wasm_eh/parquet.duckdb_extension.wasm`

Provenance: downloaded unmodified from `https://extensions.duckdb.org/v1.5.5/wasm_eh/`
for the pinned `@duckdb/duckdb-wasm@1.33.1-dev64.0` build (DuckDB v1.5.5).
DuckDB and its extensions are distributed under the MIT License;
see https://github.com/duckdb/duckdb and https://duckdb.org/ for details.

At runtime the engine sets `custom_extension_repository` to
`<origin>/duckdb/extensions` before `INSTALL excel` / `LOAD excel`, and DuckDB
auto-loads `json` / `parquet` from the same local repository. No extension is
fetched from the public internet in production.

When upgrading `@duckdb/duckdb-wasm`, re-download the matching extension files
for the new DuckDB version into `public/duckdb/extensions/<version>/<bundle>/`
and update the path in `src/engine/index.ts` if the version changes.
