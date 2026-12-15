import { http } from './http.ts';
import type { ListMeta, Paginated } from './pagination.ts';
import type { Id, IsoDate } from './types.ts';

/**
 * `/api/audit-logs`: every data change, who made it and when. Read-only, and
 * root only: anyone else gets `403`. The contract is `api/docs/audit-log-api.md`.
 */

export const AUDIT_ACTIONS = ['create', 'update', 'delete', 'import'] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** By table, not by route: `/api/products` changes are logged as `item`. */
export const AUDIT_ENTITIES = [
  'sale',
  'income',
  'client_payment',
  'supplier_payment',
  'expense',
  'staff',
  'client',
  'supplier',
  'item',
  'item_type',
  'settings',
  'warehouse',
] as const;
export type AuditEntity = (typeof AUDIT_ENTITIES)[number];

export interface AuditEntry {
  id: Id;
  /** ISO timestamp, UTC. */
  occurredAt: string;
  /** The user's *current* name, not the name at the time. */
  user: { id: Id; fullName: string; email: string };
  action: AuditAction;
  entity: AuditEntity;
  /** `null` for an import, which touches many records. */
  entityId: string | null;
  /** Russian, written at the time of the change. Show it as is. */
  summary: string;
  meta: Record<string, unknown> | null;
}

export interface AuditEntryDetail extends AuditEntry {
  /** Full snapshots, not a diff. `null` on create (before) / delete (after) / import (both). */
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  /** Top-level keys that differ. Empty unless `action` is `update`. */
  changedFields: string[];
}

export interface AuditFilters {
  page?: number;
  pageSize?: number;
  user_id?: Id;
  entity?: AuditEntity;
  entity_id?: string;
  action?: AuditAction;
  /** Inclusive, as is `to`. */
  from?: IsoDate;
  to?: IsoDate;
  /** Substring of `summary`, case-insensitive. */
  search?: string;
  order?: 'asc' | 'desc';
}

export const auditService = {
  async list(filters: AuditFilters = {}): Promise<Paginated<AuditEntry>> {
    const params = Object.fromEntries(
      Object.entries(filters).filter(([, value]) => value !== undefined && value !== ''),
    );
    const response = await http.get<{ data: AuditEntry[]; meta: ListMeta }>('/audit-logs', {
      params,
    });
    return response.data;
  },

  async get(id: Id): Promise<AuditEntryDetail> {
    const response = await http.get<{ entry: AuditEntryDetail }>(`/audit-logs/${id}`);
    return response.data.entry;
  },
};
