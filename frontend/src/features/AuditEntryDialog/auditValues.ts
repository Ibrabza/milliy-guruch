import type { AuditEntity } from '../../shared/api/audit.service.ts';
import { routes } from '../../shared/lib/routes.ts';
import type { DataStore } from '../../stores/DataStore.ts';

export type Snapshot = Record<string, unknown>;

const MONEY_KEY = /(amount|price|total|paid|balance|cost|sum|value)/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

export function isMoneyKey(key: string): boolean {
  return MONEY_KEY.test(key) && !/count/i.test(key);
}

export function isDateString(value: unknown): value is string {
  return typeof value === 'string' && ISO_DATE.test(value);
}

export function isTimestampString(value: unknown): value is string {
  return typeof value === 'string' && ISO_TIMESTAMP.test(value);
}

export function isRecord(value: unknown): value is Snapshot {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The name behind an id inside a snapshot, from the data the app already holds.
 * `undefined` means "not an id field"; a record that no longer exists comes
 * back as `#id`.
 */
export function resolveId(key: string, value: unknown, data: DataStore): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const id = String(value);
  const lookup = (list: readonly { id: string; name: string }[]) =>
    list.find((row) => String(row.id) === id)?.name ?? `#${id}`;

  switch (key) {
    case 'itemId':
    case 'item_id':
      return lookup(data.items);
    case 'clientId':
    case 'client_id':
      return lookup(data.clients);
    case 'supplierId':
    case 'supplier_id':
      return lookup(data.suppliers);
    case 'typeId':
    case 'type_id':
      return lookup(data.itemTypes);
    default:
      return /(Id|_id)$/.test(key) ? `#${id}` : undefined;
  }
}

/** Where the record lives now, if it still does. */
export function liveRecordLink(
  entity: AuditEntity,
  entityId: string | null,
  data: DataStore,
): string | null {
  if (!entityId) return null;
  const has = (list: readonly { id: string }[]) => list.some((row) => String(row.id) === entityId);
  switch (entity) {
    case 'sale':
      return has(data.sales) ? routes.sale(entityId) : null;
    case 'client':
      return has(data.clients) ? routes.client(entityId) : null;
    case 'item':
      return has(data.items) ? routes.item(entityId) : null;
    case 'supplier':
      return has(data.suppliers) ? routes.supplier(entityId) : null;
    default:
      return null;
  }
}

/** Keys of both snapshots, in the order the record itself lists them. */
export function unionKeys(...snapshots: (Snapshot | null)[]): string[] {
  const keys = new Set<string>();
  for (const snapshot of snapshots) {
    if (snapshot) for (const key of Object.keys(snapshot)) keys.add(key);
  }
  return [...keys];
}

export const OUTCOME_LABELS: Record<string, string> = {
  hard_deleted: 'Удалено полностью',
  soft_deleted: 'Перемещено в архив: записи с историей не удаляются',
};
