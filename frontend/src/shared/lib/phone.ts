/**
 * Uzbek phone numbers, formatted `+998 90 123 45 67`.
 *
 * The country code is fixed rather than entered: this is an internal tool for
 * one wholesaler and every client is local, so making it typeable would only
 * create ways to get it wrong.
 */

export const PHONE_PREFIX = '+998';

/** Digits after the country code. Uzbek national numbers are exactly nine. */
export const PHONE_NATIONAL_LENGTH = 9;

/** `90 123 45 67` — operator code, then the subscriber number in three parts. */
const GROUPS = [2, 3, 2, 2];

/**
 * The national digits held in any string — typed, pasted or already formatted.
 *
 * Telling the country code apart from the number is genuinely ambiguous,
 * because `99` is a real operator code: a bare `998123456` is a valid
 * nine-digit national number, not a country code followed by six digits.
 *
 * So the literal `+998` the mask itself wrote is trusted first — anything after
 * it is national by construction, however few digits have been typed so far.
 * Only when that prefix is absent, which means the text was pasted rather than
 * masked, does length decide.
 */
export function nationalPhoneDigits(value: string): string {
  const trimmed = value.trimStart();

  if (trimmed.startsWith(PHONE_PREFIX)) {
    return trimmed.slice(PHONE_PREFIX.length).replace(/\D/g, '').slice(0, PHONE_NATIONAL_LENGTH);
  }

  let digits = trimmed.replace(/\D/g, '');
  if (digits.startsWith('998') && digits.length > PHONE_NATIONAL_LENGTH) {
    digits = digits.slice(3);
  }
  return digits.slice(0, PHONE_NATIONAL_LENGTH);
}

/** Renders national digits as `+998 90 123 45 67`. Empty stays empty, so the
 *  placeholder shows through rather than a bare country code. */
export function formatPhone(national: string): string {
  if (national.length === 0) return '';

  const parts: string[] = [];
  let offset = 0;
  for (const size of GROUPS) {
    if (offset >= national.length) break;
    parts.push(national.slice(offset, offset + size));
    offset += size;
  }
  return `${PHONE_PREFIX} ${parts.join(' ')}`;
}

/** A number is usable only once all nine national digits are present. */
export function isCompletePhone(value: string): boolean {
  return nationalPhoneDigits(value).length === PHONE_NATIONAL_LENGTH;
}
