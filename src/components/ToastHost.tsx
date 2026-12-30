import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { ToastKind } from '../types';
import './toast.css';

const ICONS: Record<ToastKind, typeof Info> = {
  success: CheckCircle2,
  error: XCircle,
  warning: AlertTriangle,
  info: Info,
};

export function ToastHost() {
  const toasts = useAppStore((s) => s.toasts);
  const dismiss = useAppStore((s) => s.dismissToast);
  return (
    <div className="toast-host" aria-live="polite" aria-atomic="false">
      {toasts.map((toast) => {
        const Icon = ICONS[toast.kind] ?? Info;
        return (
          <div key={toast.id} className={`toast toast-${toast.kind}`} role="status" data-testid="toast">
            <span className="toast-icon"><Icon size={17} /></span>
            <div className="toast-text">
              <strong>{toast.title}</strong>
              {toast.message ? <span>{toast.message}</span> : null}
            </div>
            <button type="button" className="toast-close" aria-label="Dismiss notification" onClick={() => dismiss(toast.id)}><X size={14} /></button>
          </div>
        );
      })}
    </div>
  );
}

export default ToastHost;
