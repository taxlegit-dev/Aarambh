import type { Stage } from "@/db/schema";

// The only stage changes the app allows. Anything else is refused.
const TRANSITIONS: Record<Stage, readonly Stage[]> = {
  BOOKING_PENDING: ["NAME_PENDING", "CANCELLED"],
  NAME_PENDING: ["NAME_APPLIED", "CANCELLED"],
  NAME_APPLIED: ["ADVANCE_PENDING", "NAME_REJECTED", "CANCELLED"],
  NAME_REJECTED: ["NAME_PENDING", "CANCELLED"],
  ADVANCE_PENDING: ["ONBOARDING", "CANCELLED"],
  ONBOARDING: ["DOCS_COMPLETE", "CANCELLED"],
  DOCS_COMPLETE: ["ONBOARDING", "VERIFIED", "CANCELLED"],
  VERIFIED: ["ONBOARDING", "COMPLETED", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
};

export function canTransition(from: Stage, to: Stage): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: Stage, to: Stage) {
  if (!canTransition(from, to)) throw new Error(`Stage change not allowed: ${from} → ${to}`);
}

/** The document portal is open only after the 50% payment is confirmed. */
export function isPortalUnlocked(stage: Stage): boolean {
  return stage === "ONBOARDING" || stage === "DOCS_COMPLETE" || stage === "VERIFIED" || stage === "COMPLETED";
}

/** Clients can upload or replace documents only while the review hasn't finished. */
export function canUpload(stage: Stage): boolean {
  return stage === "ONBOARDING" || stage === "DOCS_COMPLETE";
}

export const STAGE_LABEL: Record<Stage, string> = {
  BOOKING_PENDING: "Booking payment pending",
  NAME_PENDING: "Name application to file",
  NAME_APPLIED: "Name applied (MCA)",
  NAME_REJECTED: "Name rejected – waiting for client",
  ADVANCE_PENDING: "50% payment pending (locked)",
  ONBOARDING: "Documents in progress",
  DOCS_COMPLETE: "Ready for review",
  VERIFIED: "Verified",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
};

export const STAGE_ORDER: Stage[] = [
  "BOOKING_PENDING",
  "NAME_PENDING",
  "NAME_APPLIED",
  "NAME_REJECTED",
  "ADVANCE_PENDING",
  "ONBOARDING",
  "DOCS_COMPLETE",
  "VERIFIED",
  "COMPLETED",
  "CANCELLED",
];
