import { http } from './http.ts';
import type { ListParams, Paginated } from './pagination.ts';

/**
 * `GET /api/warehouses`, … — reference data.
 *
 * Any authenticated user may read; only a `root_admin` may write. An accountant
 * cannot post a receipt without looking warehouses up, so gating reads would
 * break the day job.
 */

export interface Warehouse {
  /** Bigint, returned as a string. */
  id: string;
  /** Short human-typed identifier, e.g. `TASH-01`. Uppercased by the server. */
  code: string;
  name: string;
  address: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

/** Columns the server will sort on. Anything else is a 400, not silent SQL. */
export const WAREHOUSE_SORT_KEYS = [
  'code',
  'name',
  'is_active',
  'created_at',
  'updated_at',
] as const;

export type WarehouseSortKey = (typeof WAREHOUSE_SORT_KEYS)[number];

export interface ListWarehousesParams extends ListParams {
  sort?: WarehouseSortKey;
  /** Tri-state: omit to list active and inactive alike. */
  is_active?: boolean;
}

export interface CreateWarehouseInput {
  /** Letters, digits, hyphens and underscores; max 32. Uppercased server-side. */
  code: string;
  name: string;
  address?: string | null;
  is_active?: boolean;
}

/**
 * A PATCH. An omitted field is left alone; an explicit `null` clears a nullable
 * column. At least one field is required — an empty body is a 400, because it
 * is almost always a misspelled field name that would otherwise report success
 * having changed nothing.
 */
export interface UpdateWarehouseInput {
  code?: string;
  name?: string;
  address?: string | null;
  is_active?: boolean;
}

export const warehousesService = {
  /**
   * `search` is case-insensitive across `code` and `name`. Note this returns
   * the `{ data, meta }` envelope rather than a bare array — the caller needs
   * `meta` to page.
   */
  async list(params: ListWarehousesParams = {}): Promise<Paginated<Warehouse>> {
    // axios drops undefined params, so an untouched filter is simply absent
    // and the server applies its own default.
    const response = await http.get<Paginated<Warehouse>>('/warehouses', { params });
    return response.data;
  },

  async get(id: string): Promise<Warehouse> {
    const response = await http.get<{ warehouse: Warehouse }>(`/warehouses/${id}`);
    return response.data.warehouse;
  },

  /** Rejects with `code: 'conflict'` and `field: 'code'` on a duplicate. */
  async create(input: CreateWarehouseInput): Promise<Warehouse> {
    const response = await http.post<{ warehouse: Warehouse }>('/warehouses', input);
    return response.data.warehouse;
  },

  async update(id: string, input: UpdateWarehouseInput): Promise<Warehouse> {
    const response = await http.patch<{ warehouse: Warehouse }>(`/warehouses/${id}`, input);
    return response.data.warehouse;
  },

  /**
   * Only when nothing references it. A warehouse with documents against it
   * rejects with `code: 'referenced'` — distinct from `conflict` because that
   * one is fixed by choosing another value and this one by not deleting at all.
   * Deactivate with `update(id, { is_active: false })` instead.
   */
  async remove(id: string): Promise<void> {
    await http.delete(`/warehouses/${id}`);
  },
};
