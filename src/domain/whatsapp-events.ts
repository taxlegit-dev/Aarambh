// Reads WhatsApp delivery reports and client replies forwarded by SmartPing.
// SmartPing passes on Meta's Cloud API format for most accounts; flat formats are accepted too,
// so the same endpoint works whichever callback style the account is set up with.

export type DeliveryStatus = "sent" | "delivered" | "read" | "failed";
export type StatusEvent = { messageId: string; status: DeliveryStatus; phone: string | null; error: string | null };
export type InboundEvent = { messageId: string | null; phone: string; text: string };
export type WhatsAppEvents = { statuses: StatusEvent[]; inbound: InboundEvent[] };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const STATUS_WORDS: Record<string, DeliveryStatus> = {
  sent: "sent",
  submitted: "sent",
  accepted: "sent",
  delivered: "delivered",
  read: "read",
  seen: "read",
  failed: "failed",
  undelivered: "failed",
  rejected: "failed",
  error: "failed",
};

export function toDeliveryStatus(v: unknown): DeliveryStatus | null {
  const s = str(v)?.toLowerCase();
  return s ? (STATUS_WORDS[s] ?? null) : null;
}

/** Last 10 digits when it is an Indian mobile number, else null. */
export function phoneFrom(v: unknown): string | null {
  const digits = str(v)?.replace(/\D/g, "") ?? "";
  const ten = digits.length >= 10 ? digits.slice(-10) : "";
  return /^[6-9]\d{9}$/.test(ten) ? ten : null;
}

function errorText(v: unknown): string | null {
  const first = arr(v)[0] ?? v;
  if (isObj(first)) return str(first.title) ?? str(first.message) ?? str(first.error_data && isObj(first.error_data) ? first.error_data.details : null) ?? str(first.code);
  return str(first);
}

function textOf(m: Obj): string | null {
  const text = m.text;
  if (isObj(text)) return str(text.body);
  if (isObj(m.button)) return str(m.button.text) ?? str(m.button.payload);
  if (isObj(m.interactive)) {
    const i = m.interactive;
    if (isObj(i.button_reply)) return str(i.button_reply.title);
    if (isObj(i.list_reply)) return str(i.list_reply.title);
  }
  return str(text) ?? str(m.body) ?? str(m.message) ?? str(m.content);
}

function fromMeta(value: Obj, out: WhatsAppEvents) {
  for (const s of arr(value.statuses)) {
    if (!isObj(s)) continue;
    const id = str(s.id);
    const status = toDeliveryStatus(s.status);
    if (id && status) out.statuses.push({ messageId: id, status, phone: phoneFrom(s.recipient_id), error: status === "failed" ? errorText(s.errors) : null });
  }
  for (const m of arr(value.messages)) {
    if (!isObj(m)) continue;
    const phone = phoneFrom(m.from);
    const text = textOf(m);
    if (phone && text) out.inbound.push({ messageId: str(m.id), phone, text });
  }
}

function fromFlat(o: Obj, out: WhatsAppEvents) {
  const status = toDeliveryStatus(o.status ?? o.event ?? o.message_status ?? o.messageStatus);
  const id = str(o.message_id ?? o.messageId ?? o.msg_id ?? o.wamid ?? o.id);
  if (status && id) {
    out.statuses.push({ messageId: id, status, phone: phoneFrom(o.recipient ?? o.to ?? o.phone ?? o.mobile), error: status === "failed" ? errorText(o.error ?? o.errors ?? o.reason) : null });
    return;
  }
  const phone = phoneFrom(o.from ?? o.mobile ?? o.phone ?? o.sender ?? o.waId ?? o.wa_id);
  const text = textOf(o);
  if (phone && text) out.inbound.push({ messageId: id, phone, text });
}

/** Never throws; unknown shapes simply give no events (the raw body is still stored). */
export function parseWhatsAppEvents(body: unknown): WhatsAppEvents {
  const out: WhatsAppEvents = { statuses: [], inbound: [] };
  const items = Array.isArray(body) ? body : [body];
  for (const item of items) {
    if (!isObj(item)) continue;
    if (Array.isArray(item.entry)) {
      for (const e of item.entry) if (isObj(e)) for (const c of arr(e.changes)) if (isObj(c) && isObj(c.value)) fromMeta(c.value, out);
    } else if (Array.isArray(item.statuses) || Array.isArray(item.messages)) {
      fromMeta(item, out);
    } else if (isObj(item.data)) {
      fromFlat(item.data, out);
    } else {
      fromFlat(item, out);
    }
  }
  return out;
}

export type OptCommand = "STOP" | "START" | null;

/** A reply that is only "STOP" (or similar) opts out of automatic messages; "START" opts back in. */
export function optCommand(text: string): OptCommand {
  const t = text.trim().toLowerCase().replace(/[.!]+$/, "");
  if (["stop", "unsubscribe", "opt out", "optout", "stop all", "cancel"].includes(t)) return "STOP";
  if (["start", "unstop", "subscribe", "opt in", "optin", "resume"].includes(t)) return "START";
  return null;
}

const RANK: Record<DeliveryStatus, number> = { sent: 1, delivered: 2, read: 3, failed: 0 };

/** Reports can arrive out of order: never move a message back from read to delivered. */
export function shouldReplaceStatus(current: string | null, next: DeliveryStatus): boolean {
  if (!current) return true;
  const cur = current as DeliveryStatus;
  if (next === "failed") return cur !== "read" && cur !== "delivered";
  if (cur === "failed") return true;
  return (RANK[next] ?? 0) > (RANK[cur] ?? 0);
}
