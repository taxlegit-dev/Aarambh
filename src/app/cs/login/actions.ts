"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { actionError, type ActionState } from "@/lib/action";
import { loginStaff } from "@/lib/auth";
import { rateLimit } from "@/lib/rate-limit";

const schema = z.object({ email: z.string().trim().email("Enter your work email"), password: z.string().min(1, "Enter your password") });

export async function staffLogin(_prev: ActionState, form: FormData): Promise<ActionState> {
  let ok = false;
  try {
    const v = schema.parse(Object.fromEntries(form));
    const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
    if (!rateLimit(`staff-login:${ip}`, 10, 15 * 60_000).ok) return { error: "Too many attempts. Try again in 15 minutes." };
    const r = await loginStaff(v.email, v.password);
    if (!r.ok) return { error: r.error };
    ok = true;
  } catch (e) {
    return actionError(e);
  }
  if (ok) redirect("/cs");
  return null;
}
