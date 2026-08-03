import argon2 from 'argon2';

/**
 * Password hashing.
 *
 * argon2id, with OWASP's "second choice" parameter set (19 MiB / t=2 / p=1).
 * These are written out rather than left to the library's defaults so that a
 * dependency bump cannot quietly change the cost of every hash in the database.
 * The encoded hash carries its own parameters, so raising them later is safe:
 * old hashes keep verifying under their original settings.
 */
const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19456, // KiB
  timeCost: 2,
  parallelism: 1,
} as const;

/**
 * Twelve characters, and nothing else.
 *
 * Composition rules (an uppercase, a digit, a symbol) push people towards
 * `Password1!` and are no longer recommended by NIST or OWASP; length is what
 * actually costs an attacker work.
 */
export const MIN_PASSWORD_LENGTH = 12;

/**
 * A real argon2id hash of a value nobody knows, verified against whenever the
 * account does not exist or has no password set.
 *
 * Without this, "unknown email" would return in microseconds while "wrong
 * password" took ~40ms, and that gap is a free account-enumeration oracle --
 * no error message needs to differ for the timing alone to answer the
 * question. Computed once at module load so the cost is identical on every
 * request rather than only after the first.
 */
const DUMMY_HASH = await argon2.hash(
  // Not a constant: a fixed string would let someone with read access to this
  // file confirm the dummy path by its output. The value never needs to be
  // recovered, so a per-process random one is strictly better.
  crypto.randomUUID() + crypto.randomUUID(),
  ARGON2_OPTIONS,
);

export function hashPassword(plaintext: string): Promise<string> {
  return argon2.hash(plaintext, ARGON2_OPTIONS);
}

/**
 * Verify a password against a stored hash.
 *
 * `storedHash` is allowed to be null -- that is a real state in this schema
 * (see 0013_auth.sql) meaning "account has no password and can never log in".
 * Rather than returning early, the null case burns a verify against DUMMY_HASH
 * so it is indistinguishable from a wrong password by timing.
 *
 * @returns true only for a genuine match.
 */
export async function verifyPassword(
  storedHash: string | null,
  plaintext: string,
): Promise<boolean> {
  if (storedHash === null) {
    await argon2.verify(DUMMY_HASH, plaintext).catch(() => false);
    return false;
  }

  try {
    return await argon2.verify(storedHash, plaintext);
  } catch {
    // A malformed hash in the database is a corrupt row, not a valid login.
    // Swallowed rather than thrown so it cannot be distinguished from a wrong
    // password by the caller.
    return false;
  }
}

/**
 * Spend the same time a real verification would, for the branch where no user
 * row was found at all.
 */
export async function burnVerifyTime(plaintext: string): Promise<void> {
  await argon2.verify(DUMMY_HASH, plaintext).catch(() => false);
}
