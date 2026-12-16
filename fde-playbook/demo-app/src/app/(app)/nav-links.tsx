"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  ["/dashboard", "朝のダッシュボード"],
  ["/orders", "受注一覧"],
  ["/warehouse", "倉庫ボード"],
  ["/inventory", "在庫・入荷"],
] as const;

export function NavLinks() {
  const path = usePathname();
  return (
    <nav className="flex gap-1">
      {LINKS.map(([href, label]) => (
        <Link
          key={href}
          href={href}
          className={`whitespace-nowrap rounded px-3 py-1.5 text-sm ${
            path.startsWith(href) ? "bg-white/20 font-medium" : "text-white/80 hover:bg-white/10"
          }`}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
