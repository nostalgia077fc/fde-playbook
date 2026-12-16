import { redirect } from "next/navigation";
import { HOME } from "@/lib/home";
import { requireUser } from "@/server/session";

export default async function Home() {
  const u = await requireUser();
  redirect(HOME[u.role]);
}
