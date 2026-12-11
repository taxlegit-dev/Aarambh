// Indian mobile numbers are stored as 10 digits (no +91).

export function normalizeIndianMobile(input: string): string | null {
  const digits = input.replace(/\D/g, "");
  const ten = digits.length === 12 && digits.startsWith("91") ? digits.slice(2) : digits.length === 11 && digits.startsWith("0") ? digits.slice(1) : digits;
  return /^[6-9]\d{9}$/.test(ten) ? ten : null;
}

/** For display: 98765 43210 */
export function formatPhone(ten: string): string {
  return `${ten.slice(0, 5)} ${ten.slice(5)}`;
}

/** Shown masked in places the client may screenshot: 98••• ••210 */
export function maskPhone(ten: string): string {
  return `${ten.slice(0, 2)}••• ••${ten.slice(7)}`;
}
