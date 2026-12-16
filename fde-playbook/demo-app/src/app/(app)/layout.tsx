import Link from "next/link";
import { ROLE_LABEL } from "@/domain/types";
import { requireUser } from "@/server/session";
import { logout } from "../actions";
import { NavLinks } from "./nav-links";
import { ToastProvider } from "@/components/Toast";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const u = await requireUser();
  return (
    <ToastProvider>
    <div className="min-h-screen">
      <header className="no-print border-b border-slate-200 bg-[#17263B] text-white">
        <div className="mx-auto flex max-w-[1400px] items-center gap-6 px-6 py-2.5">
          <Link href="/" className="whitespace-nowrap text-sm font-bold tracking-wide">
            東和商事 <span className="font-normal opacity-70">受注・在庫管理</span>
          </Link>
          <NavLinks />
          <div className="ml-auto flex items-center gap-3 text-sm">
            <span className="whitespace-nowrap">
              {u.name}
              <span className="ml-1.5 rounded bg-white/15 px-1.5 py-0.5 text-xs">{ROLE_LABEL[u.role]}</span>
            </span>
            <form action={logout}>
              <button className="rounded px-2 py-1 text-xs text-white/80 hover:bg-white/10">ログアウト</button>
            </form>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-[1400px] px-6 py-6">{children}</main>
    </div>
    </ToastProvider>
  );
}
