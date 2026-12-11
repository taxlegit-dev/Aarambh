// Checks on values read from documents. The AI reading is a helper; CS always verifies.

export const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

export function normalizePan(v: string | null | undefined): string | null {
  if (!v) return null;
  const s = v.replace(/\s/g, "").toUpperCase();
  return PAN_RE.test(s) ? s : null;
}

/** Only the last 4 digits of an Aadhaar number are kept (DPDP: data minimisation). */
export function maskAadhaar(v: string | null | undefined): string | null {
  if (!v) return null;
  const d = v.replace(/\D/g, "");
  if (d.length !== 12) return null;
  return `XXXX XXXX ${d.slice(8)}`;
}

export const ALLOWED_UPLOAD_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"] as const;
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export function extensionFor(mime: string): string {
  switch (mime) {
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    case "application/pdf":
      return "pdf";
    default:
      return "bin";
  }
}

/** Magic-byte check so a renamed file can't pretend to be a PDF or image. */
export function sniffMime(head: Uint8Array): string | null {
  const b = head;
  if (b.length >= 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return "application/pdf";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50)
    return "image/webp";
  return null;
}

/** Best guess from the file name when AI reading is off or unsure. */
export function guessTypeFromName(name: string): "PAN" | "AADHAAR" | "PHOTO" | "SIGNATURE" | "ADDRESS_PROOF" | "OFFICE_PROOF" | null {
  const n = name.toLowerCase();
  if (/\bpan\b|pan[_-]?card/.test(n)) return "PAN";
  if (/aadha?r|adhar|uidai/.test(n)) return "AADHAAR";
  if (/sign|signature/.test(n)) return "SIGNATURE";
  if (/photo|selfie|passport[_-]?size/.test(n)) return "PHOTO";
  if (/noc|office|electric|bijli|rent/.test(n)) return "OFFICE_PROOF";
  if (/statement|bank|bill|utility|address/.test(n)) return "ADDRESS_PROOF";
  return null;
}
