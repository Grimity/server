export function maskPhoneNumber(phoneNumber: string) {
  const digits = phoneNumber.replace(/\D/g, '');
  const maskTail = (part: string) =>
    part.slice(0, 2) + '*'.repeat(Math.max(part.length - 2, 0));

  return [
    digits.slice(0, 3),
    maskTail(digits.slice(3, -4)),
    maskTail(digits.slice(-4)),
  ].join('-');
}
