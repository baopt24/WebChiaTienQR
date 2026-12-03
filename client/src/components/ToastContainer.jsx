import React from 'react';
import { CheckCircle2, XCircle, AlertTriangle, Info, X } from 'lucide-react';

const TYPE_STYLES = {
  success: {
    accent: 'bg-emerald-500',
    progress: 'bg-emerald-500',
    icon: <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
  },
  error: {
    accent: 'bg-rose-500',
    progress: 'bg-rose-500',
    icon: <XCircle className="w-4 h-4 text-rose-500 shrink-0" />
  },
  warning: {
    accent: 'bg-amber-500',
    progress: 'bg-amber-500',
    icon: <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
  },
  info: {
    accent: 'bg-sky-500',
    progress: 'bg-sky-500',
    icon: <Info className="w-4 h-4 text-sky-500 shrink-0" />
  }
};

export default function ToastContainer({ toasts = [], onDismiss }) {
  if (!toasts.length) return null;

  return (
    <div className="fixed top-4 sm:top-5 right-4 left-4 sm:left-auto sm:w-96 z-[60] flex flex-col gap-2 pointer-events-none">
      {toasts.map(toast => {
        const style = TYPE_STYLES[toast.type] || TYPE_STYLES.success;
        return (
          <div
            key={toast.id}
            onClick={() => onDismiss && onDismiss(toast.id)}
            role="status"
            className="pointer-events-auto cursor-pointer relative overflow-hidden bg-white/95 backdrop-blur-md rounded-2xl shadow-xl border border-slate-100 flex items-stretch animate-toast-in group"
          >
            <div className={`w-1.5 shrink-0 ${style.accent}`} />
            <div className="flex-1 px-3.5 py-2.5 flex items-center gap-2.5 min-w-0">
              {style.icon}
              <span className="text-xs font-semibold text-slate-800 leading-snug flex-1 break-words">
                {toast.msg}
              </span>
              <X className="w-3.5 h-3.5 text-slate-300 group-hover:text-slate-500 transition shrink-0" />
            </div>
            <div className="absolute bottom-0 left-1.5 right-0 h-0.5 bg-slate-100">
              <div className={`h-full ${style.progress} animate-toast-progress`} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
