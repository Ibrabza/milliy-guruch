/**
 * Field definitions shared by suppliers and customers.
 *
 * The two tables have seven columns in common (code, name, tax_id, phone,
 * email, address, is_active) with identical rules. Defining them once means a
 * change to how a phone number is validated cannot land on one entity and miss
 * the other -- which is the failure mode that produces a customer record the
 * supplier importer refuses to accept.
 */

import { z } from 'zod';

/**
 * A short, human-typed identifier: "ACME-01". Uppercased on the way in so that
 * `acme-01` and `ACME-01` collide on the unique index rather than quietly
 * becoming two records everybody reads as the same company.
 */
export const partyCodeField = z
  .string()
  .trim()
  .min(1, { message: 'Code is required' })
  .max(32, { message: 'Code must be 32 characters or fewer' })
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, {
    message: 'Code may contain only letters, digits, hyphens and underscores',
  })
  .transform((value) => value.toUpperCase());

export const partyNameField = z
  .string()
  .trim()
  .min(1, { message: 'Name is required' })
  .max(200, { message: 'Name must be 200 characters or fewer' });

/**
 * Optional free text that clears to NULL when blank.
 *
 * An empty string and a NULL mean the same thing to anyone reading the record,
 * and storing both guarantees that some query eventually checks for only one of
 * them. Normalising at the boundary means the database only ever holds one.
 */
function optionalText(label: string, max: number): z.ZodType<string | null> {
  return z
    .string()
    .trim()
    .max(max, { message: `${label} must be ${max} characters or fewer` })
    .transform((value) => (value.length === 0 ? null : value))
    .nullable();
}

export const taxIdField = optionalText('Tax id', 64);
export const phoneField = optionalText('Phone', 40);
export const addressField = optionalText('Address', 500);

/**
 * Deliberately not `z.email()`.
 *
 * This field is nullable and frequently holds whatever was on a supplier's
 * letterhead. Rejecting a real business's odd-but-working address at the API
 * boundary blocks the record from being created at all, which is a worse
 * outcome than storing a string nobody will send mail to. The shape is checked
 * loosely enough to catch a typo'd phone number in the email column.
 */
export const emailField = z
  .string()
  .trim()
  .max(254, { message: 'Email must be 254 characters or fewer' })
  .transform((value) => (value.length === 0 ? null : value.toLowerCase()))
  .nullable()
  .refine((value) => value === null || value.includes('@'), {
    message: 'Email must contain @',
  });
