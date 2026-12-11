import "server-only";
import { env } from "@/lib/env";

// Writes status back to the Zoho CRM deal. Optional: does nothing until the
// ZOHO_CLIENT_ID / ZOHO_CLIENT_SECRET / ZOHO_REFRESH_TOKEN settings are filled in.

let token: { value: string; expiresAt: number } | null = null;

export function zohoConfigured(): boolean {
  const e = env();
  return Boolean(e.ZOHO_CLIENT_ID && e.ZOHO_CLIENT_SECRET && e.ZOHO_REFRESH_TOKEN);
}

async function accessToken(): Promise<string> {
  if (token && token.expiresAt > Date.now() + 60_000) return token.value;
  const e = env();
  const params = new URLSearchParams({
    refresh_token: e.ZOHO_REFRESH_TOKEN!,
    client_id: e.ZOHO_CLIENT_ID!,
    client_secret: e.ZOHO_CLIENT_SECRET!,
    grant_type: "refresh_token",
  });
  const res = await fetch(`${e.ZOHO_ACCOUNTS_URL}/oauth/v2/token`, { method: "POST", body: params, signal: AbortSignal.timeout(10_000) });
  const data = (await res.json()) as { access_token?: string; expires_in?: number; error?: string };
  if (!data.access_token) throw new Error(`Zoho token refresh failed: ${data.error ?? res.status}`);
  token = { value: data.access_token, expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 };
  return token.value;
}

/** Never throws: a CRM outage must not block the client. Returns false when nothing was written. */
export async function updateZohoDeal(dealId: string | null, fields: Record<string, string | number>): Promise<boolean> {
  if (!dealId || !zohoConfigured()) return false;
  try {
    const res = await fetch(`${env().ZOHO_API_URL}/crm/v6/Deals/${encodeURIComponent(dealId)}`, {
      method: "PUT",
      headers: { Authorization: `Zoho-oauthtoken ${await accessToken()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ data: [fields] }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) console.warn("[zoho] update failed", res.status, (await res.text()).slice(0, 300));
    return res.ok;
  } catch (e) {
    console.warn("[zoho] update failed", e instanceof Error ? e.message : e);
    return false;
  }
}

export const zohoFields = () => {
  const e = env();
  return {
    stage: e.ZOHO_FIELD_STAGE,
    BOOKING: e.ZOHO_FIELD_BOOKING,
    ADVANCE: e.ZOHO_FIELD_ADVANCE,
    FINAL: e.ZOHO_FIELD_FINAL,
    docsPending: e.ZOHO_FIELD_DOCS_PENDING,
  };
};
