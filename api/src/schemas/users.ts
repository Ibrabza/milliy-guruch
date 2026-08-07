import { z } from 'zod';

import { ROLES } from '../domain/user.ts';
import { MIN_PASSWORD_LENGTH } from '../services/passwords.ts';
import { emailField, MAX_PASSWORD_LENGTH } from './auth.ts';

/**
 * Length only -- no composition rules. See the note on MIN_PASSWORD_LENGTH in
 * src/services/passwords.ts.
 */
export const passwordField = z
  .string()
  .min(MIN_PASSWORD_LENGTH, {
    message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters`,
  })
  .max(MAX_PASSWORD_LENGTH);

/** Postgres bigint upper bound. */
const MAX_BIGINT = 9223372036854775807n;

const DIGITS = /^\d+$/;

/** Ids are bigint, so they arrive as digit strings rather than JS numbers. */
export const userIdParams = z.object({
  id: z
    .string()
    .regex(DIGITS, { message: 'User id must be a positive integer' })
    // Rejected here rather than at the database, so a 20-digit path segment is
    // a clean 400 instead of a 500 from a bigint overflow.
    //
    // The leading digit re-test is load-bearing. Zod runs *every* check on a
    // string even after an earlier one has failed, so this predicate is still
    // called with input the regex just rejected -- and BigInt('not-an-id')
    // throws, which escapes safeParse and surfaces as a 500 instead of the 400
    // the regex had already decided on. Returning true for non-numeric input
    // leaves the regex's own error as the reported one.
    .refine((value) => !DIGITS.test(value) || BigInt(value) <= MAX_BIGINT, {
      message: 'User id out of range',
    }),
});

export const createUserSchema = z.object({
  email: emailField,
  full_name: z.string().trim().min(1, { message: 'Full name is required' }).max(200),
  password: passwordField,
  // No default. The column defaults to 'accountant', but making the caller say
  // which role they mean is worth one extra field when the other option is
  // root_admin.
  role: z.enum(ROLES),
  /**
   * Optional, because the sensible answer is derivable: a root_admin gets the
   * permission unless the caller says otherwise, an accountant cannot have it
   * at all. The service applies that default -- see createUser -- so the
   * common case stays a three-field request.
   */
  is_root: z.boolean().optional(),
});

export const updateUserSchema = z
  .object({
    role: z.enum(ROLES).optional(),
    is_root: z.boolean().optional(),
    is_active: z.boolean().optional(),
  })
  // An empty PATCH body is a caller bug -- almost always a typo'd field name,
  // which would otherwise return 200 having changed nothing.
  .refine(
    (body) =>
      body.role !== undefined || body.is_root !== undefined || body.is_active !== undefined,
    { message: 'Provide at least one of: role, is_root, is_active' },
  );

/**
 * One endpoint, two callers:
 *
 *   - a user changing their own password, who must prove they know the current
 *     one (otherwise a borrowed unlocked laptop becomes a permanent account
 *     takeover);
 *   - a root_admin resetting somebody else's, who by definition cannot supply
 *     it.
 *
 * The schema accepts both shapes; which rule applies is decided in the service
 * from *who is calling about whom*, not from which fields happen to be present.
 * Deciding it from the payload would let anyone skip the check by omitting
 * `current_password`.
 */
export const changePasswordSchema = z.object({
  current_password: z.string().min(1).max(MAX_PASSWORD_LENGTH).optional(),
  new_password: passwordField,
});

export const listUsersQuery = z.object({
  include_inactive: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
});

export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
