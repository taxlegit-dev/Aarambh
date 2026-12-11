import "server-only";
import { maskAadhaar, normalizePan } from "@/domain/documents";
import type { DocType, Extracted } from "@/db/schema";
import { env } from "@/lib/env";

// Reads an uploaded document with an OpenAI vision model (cheaper than separate OCR + KYC APIs).
// One call does both jobs: says what the document is, and reads the useful fields.
// The result only pre-fills the screen. The client can change the type and CS verifies every document.

export type DocumentReading = {
  docType: DocType | null;
  confidence: number;
  extracted: Extracted;
  issues: string[];
};

const ISSUES = ["blurry", "cut_off", "glare", "not_a_document", "expired_or_old", "multiple_documents", "unreadable"] as const;

const SYSTEM = `You read Indian KYC documents for a company-registration service.
Classify the document and extract fields. Types:
PAN = Indian PAN card; AADHAAR = Aadhaar card or e-Aadhaar;
PHOTO = a passport-style photo of a person (not an ID card);
SIGNATURE = a handwritten signature on plain paper;
ADDRESS_PROOF = a personal bank statement, or a utility bill/phone bill in a person's name;
OFFICE_PROOF = an electricity/utility bill or NOC/rent agreement for business premises;
OTHER = anything else.
Rules: copy values exactly as printed; use null when a value is not visible; dates as DD/MM/YYYY;
for bills and statements put the bill/statement date in document_date;
report quality problems in issues. Never guess a number you cannot read.`;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["doc_type", "confidence", "person_name", "id_number", "date_of_birth", "address", "document_date", "issues"],
  properties: {
    doc_type: { type: "string", enum: ["PAN", "AADHAAR", "PHOTO", "SIGNATURE", "ADDRESS_PROOF", "OFFICE_PROOF", "OTHER"] },
    confidence: { type: "number", description: "0 to 1, how sure you are of doc_type" },
    person_name: { type: ["string", "null"] },
    id_number: { type: ["string", "null"], description: "PAN or Aadhaar number exactly as printed" },
    date_of_birth: { type: ["string", "null"] },
    address: { type: ["string", "null"] },
    document_date: { type: ["string", "null"] },
    issues: { type: "array", items: { type: "string", enum: [...ISSUES] } },
  },
} as const;

type Raw = {
  doc_type: DocType | "OTHER";
  confidence: number;
  person_name: string | null;
  id_number: string | null;
  date_of_birth: string | null;
  address: string | null;
  document_date: string | null;
  issues: string[];
};

export function documentReaderConfigured(): boolean {
  return Boolean(env().OPENAI_API_KEY);
}

export async function readDocument(bytes: Uint8Array, mime: string, fileName: string): Promise<DocumentReading | null> {
  if (!documentReaderConfigured()) return null;
  const b64 = Buffer.from(bytes).toString("base64");
  const filePart =
    mime === "application/pdf"
      ? { type: "input_file", filename: fileName || "document.pdf", file_data: `data:application/pdf;base64,${b64}` }
      : { type: "input_image", image_url: `data:${mime};base64,${b64}`, detail: "high" };

  try {
    const res = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env().OPENAI_API_KEY}` },
      body: JSON.stringify({
        model: env().OPENAI_MODEL,
        input: [
          { role: "system", content: [{ type: "input_text", text: SYSTEM }] },
          { role: "user", content: [{ type: "input_text", text: "Read this document." }, filePart] },
        ],
        text: { format: { type: "json_schema", name: "document_reading", strict: true, schema: SCHEMA } },
        max_output_tokens: 500,
        store: false,
      }),
      signal: AbortSignal.timeout(45_000),
    });
    if (!res.ok) {
      console.warn("[document-reader] OpenAI HTTP", res.status, (await res.text()).slice(0, 300));
      return null;
    }
    const data = (await res.json()) as { output?: { type: string; content?: { type: string; text?: string }[] }[] };
    const text = data.output?.flatMap((o) => o.content ?? []).find((c) => c.type === "output_text")?.text;
    if (!text) return null;
    return toReading(JSON.parse(text) as Raw);
  } catch (e) {
    console.warn("[document-reader] failed", e instanceof Error ? e.message : e);
    return null;
  }
}

/** Exported for tests: turns the model's answer into safe stored values. */
export function toReading(raw: Raw): DocumentReading {
  const docType = raw.doc_type === "OTHER" ? null : raw.doc_type;
  let number: string | null = null;
  if (docType === "PAN") number = normalizePan(raw.id_number);
  if (docType === "AADHAAR") number = maskAadhaar(raw.id_number); // full Aadhaar is never stored
  const issues = raw.issues.filter((i) => (ISSUES as readonly string[]).includes(i));
  if (docType === "PAN" && raw.id_number && !number) issues.push("unreadable");
  return {
    docType,
    confidence: Math.max(0, Math.min(1, Number(raw.confidence) || 0)),
    extracted: {
      name: raw.person_name?.slice(0, 120) ?? null,
      number,
      dob: docType === "PAN" || docType === "AADHAAR" ? raw.date_of_birth : null,
      address: raw.address?.slice(0, 400) ?? null,
      documentDate: raw.document_date,
      confidence: Math.max(0, Math.min(1, Number(raw.confidence) || 0)),
    },
    issues: [...new Set(issues)],
  };
}
