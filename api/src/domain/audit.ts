/**
 * The audit log's vocabulary and wire shapes (`/api/audit-logs`).
 *
 * The two closed lists below are also CHECK constraints in
 * migrations/0025_audit_log.sql. They are stated twice on purpose: here so the
 * compiler refuses a typo at the call site, there so nothing that bypasses this
 * code can write a row the list screen cannot render.
 */

export const AUDIT_ACTIONS = ['create', 'update', 'delete', 'import'] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/**
 * By table, not by route. `/api/products` and `/api/wholesale/items` both write
 * `products`, so both log `item`; likewise `customers` is always `client`. The
 * point is that `?entity=item&entity_id=7` returns everything that ever happened
 * to product 7, whichever screen it was done from. Which screen it was is in
 * `meta.via` where the two differ.
 */
export const AUDIT_ENTITIES = [
  'item_type',
  'item',
  'income',
  'client',
  'sale',
  'client_payment',
  'supplier',
  'supplier_payment',
  'expense',
  'staff',
  'settings',
  'warehouse',
] as const;
export type AuditEntity = (typeof AUDIT_ENTITIES)[number];

/** Who made the change, as the list screen shows them. */
export interface AuditUser {
  id: string;
  fullName: string;
  email: string;
}

/** A row of the list: everything but the two snapshots, which can be large. */
export interface AuditLogSummary {
  id: string;
  occurredAt: string;
  user: AuditUser;
  action: AuditAction;
  entity: AuditEntity;
  entityId: string | null;
  summary: string;
  meta: Record<string, unknown> | null;
}

/**
 * One entry in full.
 *
 * `before` and `after` are the record *as the API returned it* -- the same
 * shape the screen that edits it already knows how to read. `changedFields` is
 * derived from them on the way out, so the UI can highlight what moved without
 * diffing two objects itself.
 */
export interface AuditLogEntry extends AuditLogSummary {
  before: unknown;
  after: unknown;
  changedFields: string[];
}

/**
 * Top-level keys whose value differs between the two snapshots.
 *
 * Shallow on purpose. A sale's `items` either changed or it did not, and
 * "items[2].qty" is a level of detail the full before/after already shows
 * better than a path would. Compared through JSON because both sides came out
 * of jsonb and are plain data.
 *
 * Empty for a create or a delete: there is nothing to compare against, and
 * listing every field as "changed" would say nothing.
 */
export function changedFields(before: unknown, after: unknown): string[] {
  if (!isPlainObject(before) || !isPlainObject(after)) return [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys]
    .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
    .sort();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Money for a summary line: "450 000", "1 250 000,5".
 *
 * Plain spaces rather than what Intl's ru-RU produces (U+202F, a narrow
 * no-break space): the line is stored and searched with ILIKE, and somebody
 * typing "450 000" into the search box types an ordinary space.
 */
export function formatMoney(value: number | string): string {
  const text = typeof value === 'number' ? String(value) : value;
  const negative = text.startsWith('-');
  const [whole = '0', fraction] = (negative ? text.slice(1) : text).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const trimmed = fraction?.replace(/0+$/, '');
  return `${negative ? '-' : ''}${grouped}${trimmed ? `,${trimmed}` : ''}`;
}
