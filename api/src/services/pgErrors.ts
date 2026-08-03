/**
 * Turning Postgres constraint violations into errors a client can act on.
 *
 * The alternative -- SELECT first, then INSERT if nothing came back -- is a race
 * condition with a friendly face: two concurrent requests both find the SKU free
 * and one of them still gets a 500 from the unique index. The database is the
 * only place that can answer "is this value taken" atomically, so the pattern
 * throughout this codebase is to *attempt the write and translate the failure*.
 *
 * That translation needs the constraint name, which is why every mapping below
 * is keyed on one. Constraint names are part of the schema contract (they are
 * written out explicitly in the migrations, never left to Postgres to invent),
 * so keying on them is no more fragile than keying on a column name.
 */

import { conflict, referenced, unknownReference } from '../errors.ts';

/** Duplicate key value violates a unique constraint. */
export const UNIQUE_VIOLATION = '23505';
/** Insert or update on a table violates a foreign key constraint. */
export const FOREIGN_KEY_VIOLATION = '23503';

/**
 * node-postgres decorates the thrown Error with the fields of the server's
 * ErrorResponse message. They are not on the Error type, hence the narrowing.
 */
interface PgErrorFields {
  code?: string;
  constraint?: string;
  detail?: string;
  column?: string;
  table?: string;
}

function pgFields(err: unknown): PgErrorFields {
  return err instanceof Error ? (err as Error & PgErrorFields) : {};
}

export function isPgError(err: unknown, sqlstate: string): boolean {
  return pgFields(err).code === sqlstate;
}

/** The constraint that failed, or undefined if this was not a constraint error. */
export function constraintOf(err: unknown): string | undefined {
  return pgFields(err).constraint;
}

/**
 * How one constraint should be reported: which request field the caller has to
 * change, and what to tell them.
 */
export interface ConstraintReport {
  field: string;
  message: string;
}

/**
 * Re-throw a unique violation as a 409 naming the offending field, and anything
 * else untouched.
 *
 * Unmapped constraints deliberately fall through to the generic 500 path rather
 * than becoming a vague 409. A unique index nobody wrote a message for is a gap
 * in this map, and a 500 with a stack trace in the log is how it gets noticed;
 * a 409 saying "duplicate value" would look handled and hide it forever.
 */
export function translateUniqueViolation(
  err: unknown,
  reports: Readonly<Record<string, ConstraintReport>>,
): never {
  if (isPgError(err, UNIQUE_VIOLATION)) {
    const name = constraintOf(err);
    const report = name === undefined ? undefined : reports[name];

    if (report !== undefined) {
      throw conflict(report.message, report.field);
    }
  }

  throw err;
}

/**
 * Re-throw a foreign key violation as a 400 naming the field that pointed at a
 * row which does not exist.
 *
 * Only for the *outgoing* direction -- a create or update whose `category_id`
 * names no category. The incoming direction (a delete refused because something
 * still references this row) is `translateDeleteRestriction` below, and the two
 * must not be conflated: they are the same SQLSTATE with opposite meanings and
 * opposite fixes.
 */
export function translateForeignKeyViolation(
  err: unknown,
  reports: Readonly<Record<string, ConstraintReport>>,
): never {
  if (isPgError(err, FOREIGN_KEY_VIOLATION)) {
    const name = constraintOf(err);
    const report = name === undefined ? undefined : reports[name];

    if (report !== undefined) {
      // 400 rather than 404: the missing row is named by a *field of the
      // request body*, not by the URL. A 404 here would read as "the product
      // you are patching does not exist", which is a different and much more
      // alarming statement than "the category_id you supplied does not".
      throw unknownReference(report.message, report.field);
    }
  }

  throw err;
}

/**
 * The write-path translator: one call covering both directions a constraint can
 * fail on an INSERT or UPDATE.
 *
 * Services have a duplicate SKU *and* a bad category_id to worry about on the
 * same statement, and chaining the two translators by hand means catching the
 * re-throw of the first to reach the second -- which reads as if it were doing
 * something subtle when it is only plumbing. This does both lookups and
 * re-throws untouched whatever neither map claims.
 */
export function translateWriteConstraints(
  err: unknown,
  reports: {
    unique?: Readonly<Record<string, ConstraintReport>>;
    foreignKey?: Readonly<Record<string, ConstraintReport>>;
  },
): never {
  const name = constraintOf(err);

  if (name !== undefined) {
    if (isPgError(err, UNIQUE_VIOLATION)) {
      const report = reports.unique?.[name];
      if (report !== undefined) {
        throw conflict(report.message, report.field);
      }
    }

    if (isPgError(err, FOREIGN_KEY_VIOLATION)) {
      const report = reports.foreignKey?.[name];
      if (report !== undefined) {
        throw unknownReference(report.message, report.field);
      }
    }
  }

  throw err;
}

/**
 * Re-throw the FK violation raised by an ON DELETE RESTRICT as a 409.
 *
 * Every FK into the reference tables is ON DELETE RESTRICT (see the migrations),
 * so attempting the DELETE *is* the referenced-ness check -- and unlike a
 * hand-written list of `EXISTS (SELECT 1 FROM ...)` probes, it cannot go stale.
 * A migration adding a twelfth table that points at warehouses protects the
 * warehouse automatically; nobody has to remember to update this file.
 *
 * It is also the only check that is not a TOCTOU race: the probe and the delete
 * happen as one statement under the database's own locks.
 */
export function translateDeleteRestriction(err: unknown, message: string): never {
  if (isPgError(err, FOREIGN_KEY_VIOLATION)) {
    throw referenced(message);
  }

  throw err;
}
