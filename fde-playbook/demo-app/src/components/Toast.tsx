"use client";

// 成功提示放在画面右上角（12/11 法人反馈：发货、库存调整后按钮消失，提示也跟着消失）。
// Provider 放在布局里，不会随按钮一起被卸载。

import { createContext, useCallback, useContext, useState } from "react";

type Toast = { id: number; message: string };
const Ctx = createContext<(message: string) => void>(() => {});

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const show = useCallback((message: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, message }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 8000);
  }, []);
  return (
    <Ctx.Provider value={show}>
      {children}
      <div className="no-print pointer-events-none fixed right-6 top-16 z-50 flex w-[380px] flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            role="status"
            className="pointer-events-auto flex items-start gap-3 rounded-lg border border-green-300 bg-green-50 px-4 py-3 text-sm text-green-900 shadow-lg"
          >
            <span className="mt-0.5 font-bold">✓</span>
            <span className="flex-1">{t.message}</span>
            <button
              onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))}
              className="text-green-700 hover:text-green-900"
              aria-label="閉じる"
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export const useToast = () => useContext(Ctx);
