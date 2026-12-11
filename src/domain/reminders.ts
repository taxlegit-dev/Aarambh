// Reminder timing. India has a single time zone (IST = UTC+05:30, no DST).

const IST_OFFSET_MIN = 330;
const DAY = 86_400_000;
const HOUR = 3_600_000;

/** Days after the first document reminder is due: day 1, 2, 4, 7, then CS calls. */
export const DOC_REMINDER_OFFSETS_DAYS = [1, 2, 4, 7] as const;
export const MAX_DOC_REMINDERS = DOC_REMINDER_OFFSETS_DAYS.length;

/** Booking follow-ups: one a day, three in total, then sales/CS is asked to call. */
export const MAX_BOOKING_FOLLOWUPS = 3;

/** Quiet hours: no messages from 9 pm to 9 am IST. */
export const QUIET_START_HOUR = 21;
export const QUIET_END_HOUR = 9;
export const SEND_HOUR = 10;

function istHour(d: Date): number {
  const ist = new Date(d.getTime() + IST_OFFSET_MIN * 60000);
  return ist.getUTCHours();
}

export function isQuietHours(d: Date): boolean {
  const h = istHour(d);
  return h >= QUIET_START_HOUR || h < QUIET_END_HOUR;
}

/** If `d` falls in quiet hours, move it to the next 10:00 am IST. */
export function outsideQuietHours(d: Date): Date {
  if (!isQuietHours(d)) return d;
  const ist = new Date(d.getTime() + IST_OFFSET_MIN * 60000);
  const target = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), SEND_HOUR, 0, 0));
  if (ist.getUTCHours() >= QUIET_START_HOUR) target.setUTCDate(target.getUTCDate() + 1);
  return new Date(target.getTime() - IST_OFFSET_MIN * 60000);
}

/**
 * When the next document reminder is due.
 * `sentSoFar` reminders were already sent; `anchor` is when reminders started (portal unlock or a CS reject).
 * Returns null when no more automatic reminders should go out.
 */
export function nextDocReminderAt(sentSoFar: number, anchor: Date): Date | null {
  const offset = DOC_REMINDER_OFFSETS_DAYS[sentSoFar];
  if (offset === undefined) return null;
  return outsideQuietHours(new Date(anchor.getTime() + offset * DAY));
}

export function nextBookingFollowupAt(sentSoFar: number, from: Date): Date | null {
  if (sentSoFar >= MAX_BOOKING_FOLLOWUPS) return null;
  return outsideQuietHours(new Date(from.getTime() + DAY));
}

/** After a CS rejection the client hears back quickly. */
export function afterRejectReminderAt(now: Date): Date {
  return outsideQuietHours(new Date(now.getTime() + 2 * HOUR));
}
