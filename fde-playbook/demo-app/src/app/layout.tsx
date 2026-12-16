import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "東和商事 受注・在庫管理",
  description: "受注・在庫管理システム（FDE 実習用の模擬案件）",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ja">
      <body className="antialiased">{children}</body>
    </html>
  );
}
