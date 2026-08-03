import { z } from 'zod';

/**
 * Upper bound on password length.
 *
 * argon2 will happily hash a megabyte, which is exactly the problem: an
 * unauthenticated endpoint that does ~40ms of deliberately expensive work is a
 * CPU exhaustion lever if the input is unbounded. 1024 is far past any real
 * passphrase.
 */
export const MAX_PASSWORD_LENGTH = 1024;

/**
 * Emails are stored and compared lowercased and trimmed. Doing the
 * normalisation in the schema means every route sees the canonical form and no
 * lookup can miss because someone typed `Ali@Example.com`.
 */
export const emailField = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ message: 'Must be a valid email address' }).max(320));

export const loginSchema = z.object({
  email: emailField,
  /**
   * Note the absence of a minimum length here. This is a *login*, not a
   * password change: rejecting an 8-character attempt with a validation error
   * while a 12-character wrong one gets a generic failure would tell an
   * attacker something about the stored password. Everything short of empty
   * goes down the same path and comes back with the same message.
   */
  password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
});

export type LoginInput = z.infer<typeof loginSchema>;
