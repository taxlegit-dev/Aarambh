import "server-only";
import { unstable_rethrow } from "next/navigation";
import { ZodError } from "zod";
import { AppError } from "./errors";

export type ActionState = { ok?: boolean; error?: string; message?: string } | null;

/** Turns any error thrown by a server action into a message the form can show. */
export function actionError(err: unknown): ActionState {
  if (err instanceof ZodError) return { error: err.issues[0]?.message ?? "Please check the form" };
  if (err instanceof AppError) return { error: err.message };
  unstable_rethrow(err); // let Next handle redirect() / notFound()
  const ref = crypto.randomUUID().slice(0, 8);
  console.error(`[action ${ref}]`, err);
  return { error: `Something went wrong (ref ${ref}). Please try again.` };
}
