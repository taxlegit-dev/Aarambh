// Errors that are safe to show to the user. Anything else becomes a generic message.

export class AppError extends Error {
  constructor(
    message: string,
    public status = 400,
    public code = "BAD_REQUEST",
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const notFound = (what = "Not found") => new AppError(what, 404, "NOT_FOUND");
export const forbidden = (what = "You don't have access to this") => new AppError(what, 403, "FORBIDDEN");
export const conflict = (what: string) => new AppError(what, 409, "CONFLICT");
export const portalLocked = () =>
  new AppError("Your document portal is locked until the payment is confirmed.", 403, "PORTAL_LOCKED");

export function toPublicError(err: unknown): { status: number; body: { error: string; code: string; ref?: string } } {
  if (err instanceof AppError) return { status: err.status, body: { error: err.message, code: err.code } };
  const ref = crypto.randomUUID().slice(0, 8);
  console.error(`[error ${ref}]`, err);
  return { status: 500, body: { error: "Something went wrong. Please try again.", code: "INTERNAL", ref } };
}
