import { describe, expect, it } from "vitest";
import { buildChecklist, isPendingStatus } from "@/domain/checklist";
import { guessTypeFromName, maskAadhaar, normalizePan, sniffMime } from "@/domain/documents";
import { splitFee } from "@/domain/fees";
import { isQuietHours, nextDocReminderAt, outsideQuietHours } from "@/domain/reminders";
import { canTransition, isPortalUnlocked } from "@/domain/stage";
import { formatINR } from "@/lib/money";
import { normalizeIndianMobile } from "@/lib/phone";
import { toReading } from "@/services/document-reader";

const ist = (y: number, m: number, d: number, h: number, min = 0) => new Date(Date.UTC(y, m - 1, d, h, min) - 330 * 60000);

describe("fee split", () => {
  it("matches the agreed example: ₹15,000 → 2,000 + 7,500 + 5,500", () => {
    expect(splitFee(1_500_000, 200_000)).toEqual({ total: 1_500_000, booking: 200_000, advance: 750_000, final: 550_000 });
  });
  it("rejects a total smaller than twice the booking", () => {
    expect(() => splitFee(350_000, 200_000)).toThrow(/too small/);
  });
  it("formats rupees with Indian grouping", () => {
    expect(formatINR(10_000_000)).toBe("₹1,00,000");
    expect(formatINR(150)).toBe("₹1.50");
  });
});

describe("stages", () => {
  it("only allows approved transitions", () => {
    expect(canTransition("BOOKING_PENDING", "NAME_PENDING")).toBe(true);
    expect(canTransition("BOOKING_PENDING", "ONBOARDING")).toBe(false);
    expect(canTransition("NAME_REJECTED", "NAME_PENDING")).toBe(true);
    expect(canTransition("COMPLETED", "ONBOARDING")).toBe(false);
  });
  it("keeps the portal locked until the 50% is paid", () => {
    expect(isPortalUnlocked("ADVANCE_PENDING")).toBe(false);
    expect(isPortalUnlocked("ONBOARDING")).toBe(true);
  });
});

describe("checklist", () => {
  it("has 5 documents per director plus the office proof", () => {
    expect(buildChecklist(1).map((i) => i.key)).toEqual(["0:PAN", "0:AADHAAR", "0:PHOTO", "0:SIGNATURE", "0:ADDRESS_PROOF", "company:OFFICE_PROOF"]);
    expect(buildChecklist(3)).toHaveLength(16);
    expect(() => buildChecklist(0)).toThrow();
  });
  it("counts a returned document as pending again", () => {
    expect(isPendingStatus("REJECTED")).toBe(true);
    expect(isPendingStatus("UPLOADED")).toBe(false);
  });
});

describe("reminder timing (IST)", () => {
  it("treats 9 pm–9 am as quiet hours", () => {
    expect(isQuietHours(ist(2026, 12, 10, 21, 0))).toBe(true);
    expect(isQuietHours(ist(2026, 12, 10, 8, 59))).toBe(true);
    expect(isQuietHours(ist(2026, 12, 10, 9, 0))).toBe(false);
  });
  it("moves a quiet-hours time to 10 am IST", () => {
    expect(outsideQuietHours(ist(2026, 12, 10, 22, 30)).toISOString()).toBe(ist(2026, 12, 11, 10).toISOString());
    expect(outsideQuietHours(ist(2026, 12, 11, 6, 0)).toISOString()).toBe(ist(2026, 12, 11, 10).toISOString());
  });
  it("follows the day 1, 2, 4, 7 cadence, then stops", () => {
    const anchor = ist(2026, 12, 10, 12);
    expect(nextDocReminderAt(0, anchor)!.toISOString()).toBe(ist(2026, 12, 11, 12).toISOString());
    expect(nextDocReminderAt(3, anchor)!.toISOString()).toBe(ist(2026, 12, 17, 12).toISOString());
    expect(nextDocReminderAt(4, anchor)).toBeNull();
  });
});

describe("documents", () => {
  it("validates PAN and masks Aadhaar", () => {
    expect(normalizePan("abcps 1234k")).toBe("ABCPS1234K");
    expect(normalizePan("ABC1234")).toBeNull();
    expect(maskAadhaar("1234 5678 9012")).toBe("XXXX XXXX 9012");
    expect(maskAadhaar("123")).toBeNull();
  });
  it("recognises real file types from their first bytes", () => {
    expect(sniffMime(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]))).toBe("application/pdf");
    expect(sniffMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffMime(new Uint8Array([0x4d, 0x5a, 0x90, 0x00]))).toBeNull(); // .exe renamed
  });
  it("guesses a type from the file name", () => {
    expect(guessTypeFromName("Rahul_PAN_card.jpg")).toBe("PAN");
    expect(guessTypeFromName("aadhar-front.png")).toBe("AADHAAR");
    expect(guessTypeFromName("IMG_2041.jpg")).toBeNull();
  });
  it("never keeps a full Aadhaar number from the AI reading", () => {
    const r = toReading({ doc_type: "AADHAAR", confidence: 0.9, person_name: "Rahul", id_number: "1234 5678 9012", date_of_birth: "14/03/1988", address: null, document_date: null, issues: [] });
    expect(r.extracted.number).toBe("XXXX XXXX 9012");
    const pan = toReading({ doc_type: "PAN", confidence: 0.8, person_name: null, id_number: "ABCPS12", date_of_birth: null, address: null, document_date: null, issues: [] });
    expect(pan.extracted.number).toBeNull();
    expect(pan.issues).toContain("unreadable");
  });
});

describe("phone", () => {
  it("accepts common Indian formats", () => {
    expect(normalizeIndianMobile("+91 98765 43210")).toBe("9876543210");
    expect(normalizeIndianMobile("09876543210")).toBe("9876543210");
    expect(normalizeIndianMobile("12345")).toBeNull();
  });
});

import { redact } from "@/services/whatsapp";
describe("message log redaction", () => {
  it("hides passwords and login tokens", () => {
    const out = redact("advanceRequest", ["Rahul", "X LTD", "₹7,500", "https://rzp.io/i/abc", "9876543210", "Kite-1234-Maple", "https://a.taxlegit.com/l/AbCdEf123456789_-xyz"]);
    expect(out[5]).toBe("••••••");
    expect(out[6]).toBe("https://a.taxlegit.com/l/••••••");
    expect(out[3]).toBe("https://rzp.io/i/abc");
  });
});
