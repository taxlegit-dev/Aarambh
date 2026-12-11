import type { DocType } from "@/db/schema";

export const PERSON_DOCS: DocType[] = ["PAN", "AADHAAR", "PHOTO", "SIGNATURE", "ADDRESS_PROOF"];
export const COMPANY_DOCS: DocType[] = ["OFFICE_PROOF"];

export const DOC_INFO: Record<DocType, { label: string; hint: string }> = {
  PAN: { label: "PAN card", hint: "Front side, all 4 corners visible" },
  AADHAAR: { label: "Aadhaar card", hint: "Front and back, or e-Aadhaar PDF" },
  PHOTO: { label: "Passport-size photo", hint: "Plain background, face clearly visible" },
  SIGNATURE: { label: "Specimen signature", hint: "Sign on white paper, then photograph" },
  ADDRESS_PROOF: { label: "Address proof", hint: "Bank statement or utility bill, last 2 months" },
  OFFICE_PROOF: { label: "Office address proof", hint: "Electricity bill + NOC if rented" },
};

export const personKey = (personIndex: number, type: DocType) => `${personIndex}:${type}`;
export const COMPANY_KEY = "company:OFFICE_PROOF";

export type ChecklistSeed = { key: string; type: DocType; personIndex: number | null };

/** 5 documents per director + 1 office proof for the company. */
export function buildChecklist(directorsCount: number): ChecklistSeed[] {
  if (!Number.isInteger(directorsCount) || directorsCount < 1 || directorsCount > 15) {
    throw new Error("Directors count must be between 1 and 15");
  }
  const items: ChecklistSeed[] = [];
  for (let i = 0; i < directorsCount; i++) {
    for (const t of PERSON_DOCS) items.push({ key: personKey(i, t), type: t, personIndex: i });
  }
  items.push({ key: COMPANY_KEY, type: "OFFICE_PROOF", personIndex: null });
  return items;
}

/** A document still counts as pending until a file is uploaded, and again after CS rejects it. */
export function isPendingStatus(status: "PENDING" | "UPLOADED" | "VERIFIED" | "REJECTED"): boolean {
  return status === "PENDING" || status === "REJECTED";
}
