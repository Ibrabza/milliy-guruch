/**
 * The query-string vocabulary shared by every list endpoint.
 *
 * Four entities answering `?page=2&pageSize=25&sort=name&order=desc&search=rice`
 * identically is worth more than four bespoke schemas that each got the edge
 * cases slightly differently right. Entity-specific filters are added on top by
 * `listQuery` below; the pagination and sorting half never varies.
 */

import { z } from 'zod';

export const DEFAULT_PAGE_SIZE = 50;

/**
 * A hard ceiling, not a suggestion. Without it `?pageSize=1000000` is an
 * unauthenticated-adjacent way to ask the database to materialise the entire
 * products table into JSON, and the first anyone hears of it is the OOM.
 * Clamping silently would be worse than rejecting: the caller would page
 * through what it believed were 1000-row pages and skip 80% of the rows.
 */
export const MAX_PAGE_SIZE = 200;

const DIGITS = /^\d+$/;

/** Postgres bigint upper bound. */
const MAX_BIGINT = 9223372036854775807n;

/**
 * Path/body ids for bigint primary keys.
 *
 * Ids leave this API as strings because node-postgres returns bigint as text
 * (see src/db/pool.ts), so they arrive as strings too and are never put through
 * a JS number.
 *
 * The `!DIGITS.test(value) ||` guard in the refine is load-bearing and is the
 * same one src/schemas/users.ts documents at length: zod runs every check even
 * after an earlier one failed, so this predicate still sees input the regex just
 * rejected, and a bare `BigInt('abc')` would throw straight past safeParse and
 * surface as a 500 instead of the 400 the regex had already decided on.
 */
export function idField(label: string): z.ZodType<string> {
  return z
    .string()
    .regex(DIGITS, { message: `${label} must be a positive integer` })
    .refine((value) => !DIGITS.test(value) || BigInt(value) <= MAX_BIGINT, {
      message: `${label} out of range`,
    });
}

/** `{ id }` path params for `/api/<entity>/:id`. */
export function idParams(label: string): z.ZodObject<{ id: z.ZodType<string> }> {
  return z.object({ id: idField(label) });
}

/**
 * A bounded integer arriving as a query string.
 *
 * Written out rather than `z.coerce.number()` because coercion accepts things
 * no one meant: `?page=` becomes 0, `?page=true` becomes 1, and `?page=1.5`
 * becomes a non-integer that only fails two checks later with a message about
 * integers rather than about the request. A digits-only regex says what is
 * actually allowed and produces one clear message when it is not.
 */
function intQuery(
  label: string,
  bounds: { min: number; max: number; fallback: number },
): z.ZodDefault<z.ZodType<number>> {
  return z
    .string()
    .regex(DIGITS, { message: `${label} must be a positive integer` })
    .transform(Number)
    .refine((value) => value >= bounds.min && value <= bounds.max, {
      message: `${label} must be between ${bounds.min} and ${bounds.max}`,
    })
    .default(bounds.fallback);
}

/**
 * `?flag=true` as a real boolean.
 *
 * Strict about the two spellings rather than treating "present" as true: with
 * presence semantics `?includeDeleted=false` would *enable* soft-deleted rows,
 * which is the exact opposite of what whoever typed it wanted.
 */
export function booleanQuery(label: string): z.ZodDefault<z.ZodType<boolean>> {
  return z
    .enum(['true', 'false'], { message: `${label} must be true or false` })
    .transform((value) => value === 'true')
    .default(false);
}

/** The same as `booleanQuery` but tri-state: absent means "no filter". */
export function optionalBooleanQuery(label: string): z.ZodOptional<z.ZodType<boolean>> {
  return z
    .enum(['true', 'false'], { message: `${label} must be true or false` })
    .transform((value) => value === 'true')
    .optional();
}

/**
 * Free-text search term.
 *
 * Trimmed, and an all-whitespace term becomes `undefined` rather than a filter
 * matching everything -- `?search=%20` should list the catalogue, not return
 * whatever `ILIKE '% %'` happens to hit.
 */
export const searchQuery = z
  .string()
  .trim()
  .max(200, { message: 'search must be 200 characters or fewer' })
  .transform((value) => (value.length === 0 ? undefined : value))
  .optional();

/**
 * A `numeric(18, 4)` money or quantity value.
 *
 * Accepted as a string or a number and *carried as a string* from here to the
 * database, which is the whole point. numeric(18,4) holds values a JS double
 * cannot represent exactly, and node-postgres already returns numerics as
 * strings on the way out (see src/db/pool.ts) -- letting them become floats on
 * the way in would make a price that survives a round trip a matter of luck.
 *
 * A JSON number is still accepted because clients send them, but it is
 * stringified immediately and never arithmetic'd. Anything with more than four
 * decimal places is rejected rather than silently rounded: a caller sending
 * 1.00005 has a bug, and storing 1.0001 hides it.
 */
export function decimalField(label: string): z.ZodType<string> {
  return z
    .union([z.string(), z.number()])
    .transform((value) => (typeof value === 'number' ? String(value) : value.trim()))
    .refine((value) => /^\d+(\.\d{1,4})?$/.test(value), {
      message: `${label} must be a non-negative number with at most 4 decimal places`,
    })
    .refine((value) => value.replace('.', '').replace(/^0+/, '').length <= 18, {
      message: `${label} is too large for numeric(18, 4)`,
    });
}

/**
 * The half of a list query that is identical for every entity.
 *
 * Spread into each entity's schema rather than returned by a generic factory:
 * a factory taking "sortable columns plus extra filters" needs a return type
 * elaborate enough that it only type-checks with a cast, and a cast in the one
 * place whose whole job is to make untrusted input safe is a bad trade for the
 * three characters it saves at the call site.
 *
 *   z.object({ ...listQueryBase, sort: sortField(KEYS, 'code'), is_active: ... })
 */
export const listQueryBase = {
  page: intQuery('page', { min: 1, max: Number.MAX_SAFE_INTEGER, fallback: 1 }),
  pageSize: intQuery('pageSize', { min: 1, max: MAX_PAGE_SIZE, fallback: DEFAULT_PAGE_SIZE }),
  order: z.enum(['asc', 'desc'], { message: 'order must be asc or desc' }).default('asc'),
  search: searchQuery,
} as const;

/**
 * `sort`, restricted to the columns this entity actually allows sorting on.
 *
 * An enum rather than a string for one reason above all: the value reaches an
 * ORDER BY clause, and ORDER BY cannot be parameterised. The set of legal sort
 * keys therefore has to be closed *before* it gets anywhere near SQL, and a zod
 * enum closes it at the request boundary, where the failure is a clean 400
 * instead of a syntax error -- or an injection -- deep in a service.
 */
export function sortField<const Keys extends readonly [string, ...string[]]>(
  sortable: Keys,
  fallback: Keys[number],
): z.ZodDefault<z.ZodEnum<{ [K in Keys[number]]: K }>> {
  return z
    .enum(sortable, { message: `sort must be one of: ${sortable.join(', ')}` })
    .default(fallback);
}
