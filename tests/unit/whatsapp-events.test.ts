import { describe, expect, it } from "vitest";
import { optCommand, parseWhatsAppEvents, phoneFrom, shouldReplaceStatus } from "@/domain/whatsapp-events";
import { zohoNumber } from "@/lib/zoho-auth";
import { messageIdFrom } from "@/services/whatsapp";

describe("WhatsApp webhook payloads", () => {
  it("reads Meta-format statuses and replies (text, button, list)", () => {
    const e = parseWhatsAppEvents({
      entry: [
        {
          changes: [
            {
              value: {
                statuses: [
                  { id: "w1", status: "delivered", recipient_id: "918860725996" },
                  { id: "w2", status: "failed", recipient_id: "918860725996", errors: [{ code: 131026, title: "Message undeliverable" }] },
                ],
                messages: [
                  { from: "918860725996", id: "m1", type: "text", text: { body: "hello" } },
                  { from: "918860725996", id: "m2", type: "button", button: { text: "STOP" } },
                  { from: "918860725996", id: "m3", type: "interactive", interactive: { list_reply: { title: "Call me" } } },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(e.statuses).toEqual([
      { messageId: "w1", status: "delivered", phone: "8860725996", error: null },
      { messageId: "w2", status: "failed", phone: "8860725996", error: "Message undeliverable" },
    ]);
    expect(e.inbound.map((m) => m.text)).toEqual(["hello", "STOP", "Call me"]);
  });

  it("reads flat and wrapped formats, and arrays of them", () => {
    expect(parseWhatsAppEvents([{ messageId: "a", status: "READ" }, { data: { msg_id: "b", event: "undelivered", reason: "blocked" } }]).statuses).toEqual([
      { messageId: "a", status: "read", phone: null, error: null },
      { messageId: "b", status: "failed", phone: null, error: "blocked" },
    ]);
    expect(parseWhatsAppEvents({ mobile: "8860725996", text: "STOP" }).inbound).toEqual([{ messageId: null, phone: "8860725996", text: "STOP" }]);
  });

  it("ignores junk without throwing", () => {
    for (const b of [null, 1, "x", { entry: "no" }, { status: "weird", id: "1" }]) expect(parseWhatsAppEvents(b)).toEqual({ statuses: [], inbound: [] });
  });

  it("STOP / START words; anything longer is a normal reply", () => {
    expect(optCommand(" Stop. ")).toBe("STOP");
    expect(optCommand("UNSUBSCRIBE")).toBe("STOP");
    expect(optCommand("start")).toBe("START");
    expect(optCommand("please stop calling at night")).toBeNull();
  });

  it("delivery status never goes backwards", () => {
    expect(shouldReplaceStatus(null, "sent")).toBe(true);
    expect(shouldReplaceStatus("read", "delivered")).toBe(false);
    expect(shouldReplaceStatus("sent", "read")).toBe(true);
    expect(shouldReplaceStatus("delivered", "failed")).toBe(false);
    expect(shouldReplaceStatus("sent", "failed")).toBe(true);
  });

  it("phone and message id helpers", () => {
    expect(phoneFrom("+91 88607 25996")).toBe("8860725996");
    expect(phoneFrom("12345")).toBeNull();
    expect(messageIdFrom('{"messages":[{"id":"wamid.X"}]}')).toBe("wamid.X");
    expect(messageIdFrom('{"data":{"message_id":42}}')).toBe("42");
    expect(messageIdFrom("OK")).toBeUndefined();
  });
});

describe("Zoho number fields", () => {
  it("reads the text Zoho sends", () => {
    expect(zohoNumber("15,000.00")).toBe(15000);
    expect(zohoNumber("₹ 7500")).toBe(7500);
    expect(zohoNumber("")).toBeUndefined();
    expect(zohoNumber(3)).toBe(3);
  });
});
