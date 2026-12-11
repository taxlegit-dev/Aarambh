// Fee split agreed with the business (all values in paise):
//   booking = fixed amount (₹2,000 by default)
//   advance = 50% of the TOTAL fee
//   final   = total − booking − advance
// Example: total ₹15,000 → booking ₹2,000, advance ₹7,500, final ₹5,500.

export type FeeSplit = { total: number; booking: number; advance: number; final: number };

export function splitFee(totalPaise: number, bookingPaise: number): FeeSplit {
  if (!Number.isInteger(totalPaise) || !Number.isInteger(bookingPaise)) throw new Error("Amounts must be whole paise");
  if (bookingPaise <= 0) throw new Error("Booking amount must be positive");
  const advance = Math.round(totalPaise / 2);
  const final = totalPaise - bookingPaise - advance;
  if (final < 0) {
    throw new Error(`Total fee is too small: it must be at least twice the booking amount (₹${(bookingPaise * 2) / 100}).`);
  }
  return { total: totalPaise, booking: bookingPaise, advance, final };
}

export function amountFor(kind: "BOOKING" | "ADVANCE" | "FINAL", split: FeeSplit): number {
  return kind === "BOOKING" ? split.booking : kind === "ADVANCE" ? split.advance : split.final;
}
