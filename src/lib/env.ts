import "server-only";
import { z } from "zod";

// Required settings fail fast at start-up; integrations are optional so the app
// can run locally before every account is connected (messages are then logged as SKIPPED).
const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.string().url().default("http://localhost:3000"),
  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters"),
  DATA_ENCRYPTION_KEY: z.string().min(32, "DATA_ENCRYPTION_KEY must be at least 32 characters").optional(),
  CRON_SECRET: z.string().min(16).optional(),
  DEV_TOOLS: z.string().optional(),

  AWS_REGION: z.string().default("ap-south-1"),
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional(),
  S3_BUCKET: z.string().optional(),
  // Set only for an S3-compatible store such as MinIO (e.g. http://localhost:9000). Leave empty for AWS S3.
  S3_ENDPOINT: z.string().url().optional().or(z.literal("")),

  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL: z.string().default("gpt-4o-mini"),

  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  PAYMENT_LINK_EXPIRY_DAYS: z.coerce.number().int().min(1).max(180).default(7),
  STATIC_UPI_QR_URL: z.string().url().optional().or(z.literal("")),
  STATIC_UPI_ID: z.string().optional(),

  BOOKING_AMOUNT: z.coerce.number().int().positive().default(2000),

  SMARTPING_AUTH_KEY: z.string().optional(),
  // Language code the templates were approved in (SmartPing lang_code), e.g. "en" or "en_US"
  SMARTPING_LANG: z.string().default("en"),
  // Secret in the delivery-report callback URL (?secret=…) or X-Webhook-Secret header
  SMARTPING_WEBHOOK_SECRET: z.string().min(16, "SMARTPING_WEBHOOK_SECRET must be at least 16 characters").optional(),

  ZOHO_WEBHOOK_SECRET: z.string().optional(),
  ZOHO_ACCOUNTS_URL: z.string().default("https://accounts.zoho.in"),
  ZOHO_API_URL: z.string().default("https://www.zohoapis.in"),
  ZOHO_CLIENT_ID: z.string().optional(),
  ZOHO_CLIENT_SECRET: z.string().optional(),
  ZOHO_REFRESH_TOKEN: z.string().optional(),
  ZOHO_FIELD_STAGE: z.string().default("Aarambh_Stage"),
  ZOHO_FIELD_BOOKING: z.string().default("Booking_Payment"),
  ZOHO_FIELD_ADVANCE: z.string().default("Advance_Payment"),
  ZOHO_FIELD_FINAL: z.string().default("Final_Payment"),
  ZOHO_FIELD_DOCS_PENDING: z.string().default("Docs_Pending"),
});

export type Env = z.infer<typeof schema>;

let cached: Env | null = null;

export function env(): Env {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${issues}`);
  }
  cached = parsed.data;
  return cached;
}

/** Dev-only helpers (simulated payments) are never available in production. */
export function devToolsEnabled(): boolean {
  const e = env();
  return e.NODE_ENV !== "production" && e.DEV_TOOLS === "1";
}

/** For tests: forget the cached values after changing process.env. */
export function resetEnvCache() {
  cached = null;
}
