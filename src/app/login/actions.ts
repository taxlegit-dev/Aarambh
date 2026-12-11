"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { actionError, type ActionState } from "@/lib/action";
import { loginClientWithPassword } from "@/lib/auth";
import { normalizeIndianMobile } from "@/lib/phone";
import { rateLimit } from "@/lib/rate-limit";

const schema = z.object({ phone: z.string(), password: z.string().min(1, "Enter your password").max(100) });

export async function clientLogin(_prev: ActionState, form: FormData): Promise<ActionState> {
  let ok = false;
  try {
    const { phone, password } = schema.parse(Object.fromEntries(form));
    const p = normalizeIndianMobile(phone);
    if (!p) return { error: "Enter your 10-digit mobile number." };
    const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
    const limit = rateLimit(`client-login:${ip}`, 10, 15 * 60_000);
    if (!limit.ok) return { error: `Too many attempts. Try again in ${Math.ceil(limit.retryAfterSec / 60)} minutes.` };
    const res = await loginClientWithPassword(p, password);
    if (!res.ok) return { error: res.error };
    ok = true;
  } catch (e) {
    return actionError(e);
  }
  if (ok) redirect("/app");
  return null;
}
