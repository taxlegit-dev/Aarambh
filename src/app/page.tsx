import { redirect } from "next/navigation";
import { getClientSession, getStaffSession } from "@/lib/auth";

export default async function Home() {
  if (await getClientSession()) redirect("/app");
  if (await getStaffSession()) redirect("/cs");
  redirect("/login");
}
