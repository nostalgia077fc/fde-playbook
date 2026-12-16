"use client";

export function PrintButton() {
  return <button onClick={() => window.print()} className="rounded bg-blue-700 px-4 py-2 text-sm text-white">印刷する</button>;
}
