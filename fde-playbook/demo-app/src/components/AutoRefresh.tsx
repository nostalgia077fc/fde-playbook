"use client";

// 仓库看板和早报定时取最新数据（其他人改了订单，不用手动刷新也能看到）。
// 只是"显示"及时；真正防止按旧数据操作的是服务端的版本号检查。

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

export function AutoRefresh({ seconds = 30 }: { seconds?: number }) {
  const router = useRouter();
  const [at, setAt] = useState<Date | null>(null);
  useEffect(() => {
    setAt(new Date());
    const t = setInterval(() => {
      // 页面在后台、或有人正在输入（例如版本号）时不刷新
      if (document.visibilityState !== "visible") return;
      const el = document.activeElement;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return;
      router.refresh();
      setAt(new Date());
    }, seconds * 1000);
    return () => clearInterval(t);
  }, [router, seconds]);
  if (!at) return null;
  const hh = String(at.getHours()).padStart(2, "0");
  const mm = String(at.getMinutes()).padStart(2, "0");
  const ss = String(at.getSeconds()).padStart(2, "0");
  return (
    <span className="no-print text-xs text-slate-500">
      {seconds}秒ごとに自動更新（最終 {hh}:{mm}:{ss}）
    </span>
  );
}
