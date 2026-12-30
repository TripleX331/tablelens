import { useCallback, useEffect, useState } from 'react';
import type { QueryEngine } from '../engine/types';
import { useAppStore } from '../store/useAppStore';
import { errorMessage } from '../lib/id';

export function useEngineBoot(engine: QueryEngine) {
  const [bootSeq, setBootSeq] = useState(0);
  const [bootLabel, setBootLabel] = useState('Starting the local compute engine…');
  const setEngineStatus = useAppStore((s) => s.setEngineStatus);
  const setEngineReady = useAppStore((s) => s.setEngineReady);
  const status = useAppStore((s) => s.engineStatus);
  const error = useAppStore((s) => s.engineError);
  const version = useAppStore((s) => s.engineVersion);
  const opfs = useAppStore((s) => s.engineOpfs);

  useEffect(() => {
    let alive = true;
    setEngineStatus('booting');
    setBootLabel('Starting the local compute engine…');
    engine
      .init((p) => { if (alive && p.label) setBootLabel(p.label); })
      .then((info) => {
        if (!alive) return;
        setEngineReady({ version: info.version, opfs: info.opfs });
        setBootLabel('Local compute engine ready');
      })
      .catch((err) => {
        if (!alive) return;
        setEngineStatus('error', errorMessage(err));
        setBootLabel('Local compute engine failed to start');
      });
    return () => { alive = false; };
  }, [engine, bootSeq, setEngineStatus, setEngineReady]);

  const retry = useCallback(() => setBootSeq((n) => n + 1), []);
  return { status, error, version, opfs, bootLabel, retry };
}
