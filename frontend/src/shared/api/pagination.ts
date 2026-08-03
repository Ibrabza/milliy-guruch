/**
 * The list envelope and query vocabulary shared by every paginated endpoint.
 *
 * `GET /api/warehouses` answers `{ data, meta }`; per docs/api.md that is the
 * shape the other list endpoints are meant to converge on, so it lives here
 * rather than inside one service. (`GET /api/users` is still a bare
 * `{ users: [...] }` — a known inconsistency, recorded in the API docs.)
 */

export interface ListMeta {
  page: number;
  pageSize: number;
  total: number;
  /** `0` when nothing matched, not `1`. */
  totalPages: number;
}

export interface Paginated<T> {
  data: T[];
  meta: ListMeta;
}

/** The half of a list query that never varies between entities. */
export interface ListParams {
  page?: number;
  /**
   * Above `MAX_PAGE_SIZE` the server answers 400 rather than clamping — a
   * silently clamped page would make a client paging through "1000-row pages"
   * skip most of the rows.
   */
  pageSize?: number;
  search?: string;
  order?: 'asc' | 'desc';
}

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 200;
