import { useCallback, useEffect, useRef, useState } from 'react';
import { wasmEngine } from './engine';
import { useAppStore } from './store/useAppStore';
import { useEngineBoot } from './hooks/useEngineBoot';
import { useQueryCoordinator } from './hooks/useQueryCoordinator';
import { useImportFlow } from './hooks/useImportFlow';
import { useProfileAutoStart } from './features/profile/useProfileRunner';
import { LandingPage } from './features/landing/LandingPage';
import { ImportDialog } from './features/import/ImportDialog';
import type { ImportDialogConfig } from './features/import/ImportDialog';
import { ImportProgressOverlay } from './features/import/ImportProgressOverlay';
import { Workbench } from './components/Workbench';
import { ToastHost } from './components/ToastHost';
import type { SampleDataset } from './data/samples';
import { sampleMime } from './data/samples';
import type { SavedWorkspace } from './types';
import { errorMessage } from './lib/id';

export function App() {
  const hydrateLocalState = useAppStore((s) => s.hydrateLocalState);
  const dataset = useAppStore((s) => s.dataset);
  const workspaces = useAppStore((s) => s.workspaces);
  const importOpen = useAppStore((s) => s.importOpen);
  const openImport = useAppStore((s) => s.openImport);
  const closeImport = useAppStore((s) => s.closeImport);
  const restoreWorkspace = useAppStore((s) => s.restoreWorkspace);
  const removeWorkspace = useAppStore((s) => s.removeWorkspace);
  const persistCurrentWorkspace = useAppStore((s) => s.persistCurrentWorkspace);
  const pushToast = useAppStore((s) => s.pushToast);
  const engineOpfs = useAppStore((s) => s.engineOpfs);

  const boot = useEngineBoot(wasmEngine);
  const ready = boot.status === 'ready';
  useQueryCoordinator(wasmEngine, ready);
  useProfileAutoStart(ready ? wasmEngine : undefined, dataset);
  const { runImport, progress, importing, error: importError, clearError } = useImportFlow(wasmEngine);

  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [dialogKey, setDialogKey] = useState(0);
  const [sampleBusyId, setSampleBusyId] = useState<string | null>(null);
  const sampleBusyRef = useRef(false);
  const restoringRef = useRef(false);

  useEffect(() => {
    hydrateLocalState();
  }, [hydrateLocalState]);

  const handleOpenImportBlank = useCallback(() => {
    persistCurrentWorkspace();
    setPendingFiles([]);
    setDialogKey((k) => k + 1);
    clearError();
    openImport();
  }, [persistCurrentWorkspace, clearError, openImport]);

  const handleFilesPicked = useCallback((files: File[]) => {
    setPendingFiles(files);
    setDialogKey((k) => k + 1);
    clearError();
    openImport();
  }, [clearError, openImport]);

  const handleCloseImport = useCallback(() => {
    if (importing) return;
    closeImport();
    setPendingFiles([]);
    clearError();
  }, [importing, closeImport, clearError]);

  const handleStartFromDialog = useCallback(async (config: ImportDialogConfig) => {
    await runImport({
      files: config.files,
      format: config.format,
      pattern: config.pattern,
      datasetName: config.datasetName,
      tolerant: config.tolerant,
      header: config.header,
      encoding: config.encoding,
      delimiter: config.delimiter,
      sourceKind: 'file',
    });
  }, [runImport]);

  const handleSample = useCallback(async (sample: SampleDataset) => {
    if (sampleBusyRef.current || importing) return;
    if (!ready) {
      pushToast('warning', 'The local engine is still starting', 'The first load takes about 2–4 seconds. Try the sample again in a moment.');
      return;
    }
    sampleBusyRef.current = true;
    setSampleBusyId(sample.id);
    closeImport();
    setPendingFiles([]);
    try {
      const files = await Promise.all(
        sample.files.map(async (f) => {
          const resp = await fetch(f.path);
          if (!resp.ok) throw new Error(`Could not load sample file ${f.name} (HTTP ${resp.status})`);
          const blob = await resp.blob();
          return new File([blob], f.name, { type: sampleMime(sample.format) });
        }),
      );
      await runImport({
        files,
        format: sample.format,
        pattern: sample.pattern,
        datasetName: sample.datasetName,
        tolerant: Boolean(sample.tolerant),
        header: true,
        encoding: 'auto',
        delimiter: 'auto',
        sourceKind: 'sample',
      });
    } catch (err) {
      pushToast('error', 'Could not load the sample data', errorMessage(err));
    } finally {
      sampleBusyRef.current = false;
      setSampleBusyId(null);
    }
  }, [importing, ready, closeImport, runImport, pushToast]);

  const handleRestoreWorkspace = useCallback(async (ws: SavedWorkspace) => {
    if (restoringRef.current || importing || sampleBusyRef.current) return;
    if (!ready) {
      pushToast('warning', 'The local engine is still starting', 'Wait a few seconds, then continue your last analysis.');
      return;
    }
    if (!ws.persistent || !engineOpfs || !wasmEngine.isOpfs()) {
      pushToast('warning', 'Cannot restore the local workspace', 'This session was not persisted to OPFS. Import the original file again.');
      return;
    }
    restoringRef.current = true;
    try {
      const tables = await wasmEngine.listTables();
      if (!tables.includes(ws.dataset.rawTable)) {
        pushToast('error', 'The local table is missing', 'The browser may have cleared local data. Re-import the original file and try again.');
        return;
      }
      const ok = restoreWorkspace(ws.id);
      if (ok) {
        pushToast('success', 'Previous analysis restored', `${ws.name} · ${ws.dataset.rowCount.toLocaleString('en-US')} rows loaded from local OPFS.`);
      }
    } catch (err) {
      pushToast('error', 'Could not restore the local workspace', errorMessage(err));
    } finally {
      restoringRef.current = false;
    }
  }, [ready, importing, engineOpfs, restoreWorkspace, pushToast]);

  const handleDeleteWorkspace = useCallback(async (ws: SavedWorkspace) => {
    if (importing || sampleBusyRef.current) return;
    try {
      if (ready) await wasmEngine.dropTable(ws.dataset.rawTable);
    } catch {
      // The table may already be missing; removing the metadata is still safe.
    }
    removeWorkspace(ws.id);
    pushToast('info', 'Local workspace deleted', `The local table and access record for “${ws.name}” were removed from this device.`);
  }, [importing, ready, removeWorkspace, pushToast]);

  const showWorkbench = Boolean(dataset) && ready;

  return (
    <div className="app-root">
      {showWorkbench ? (
        <Workbench engine={wasmEngine} onOpenImport={handleOpenImportBlank} />
      ) : (
        <LandingPage
          engineStatus={boot.status}
          engineError={boot.error}
          engineVersion={boot.version}
          engineOpfs={boot.opfs}
          workspaces={workspaces}
          sampleBusyId={sampleBusyId}
          onRetryBoot={boot.retry}
          onFilesPicked={handleFilesPicked}
          onSample={handleSample}
          onOpenImport={handleOpenImportBlank}
          onRestoreWorkspace={handleRestoreWorkspace}
          onDeleteWorkspace={handleDeleteWorkspace}
        />
      )}

      {importOpen ? (
        <ImportDialog
          key={dialogKey}
          initialFiles={pendingFiles}
          engineStatus={boot.status}
          engineVersion={boot.version}
          importing={importing}
          error={importError}
          onClose={handleCloseImport}
          onClearError={clearError}
          onStart={handleStartFromDialog}
          onPickSample={handleSample}
        />
      ) : null}

      <ImportProgressOverlay progress={progress} />
      <ToastHost />
    </div>
  );
}

export default App;
