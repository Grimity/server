const ADULT_AGE = 19;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

export function isAdultByBirthDate(birthDate: Date, now = new Date()) {
  const kstYear = new Date(now.getTime() + KST_OFFSET_MS).getUTCFullYear();
  return kstYear - birthDate.getUTCFullYear() >= ADULT_AGE;
}
