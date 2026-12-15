import { HttpRepository } from './httpRepository.ts';
import type { Repository } from './repository.ts';

/**
 * The one place that decides where the wholesale data comes from.
 *
 * `/api/wholesale`, and nothing else — there is no local or seeded data left in
 * the app. Every item, income, client, sale and payment on screen is a row in
 * Postgres, so the API must be running for the app to show anything.
 */
export const repository: Repository = new HttpRepository();

export type { Repository } from './repository.ts';
export * from './types.ts';

/* ── the HTTP layer ───────────────────────────────────────────────────────
   Typed clients for the endpoints the API does serve today. Each mirrors one
   section of api/docs/api.md; every one of them rejects with `ApiError`.
   ───────────────────────────────────────────────────────────────────────── */

export { http, ApiError } from './http.ts';
export type { ApiErrorBody } from './http.ts';

export { authService } from './auth.service.ts';
export type { LoginCredentials } from './auth.service.ts';

export { usersService, ROLES } from './users.service.ts';
export type {
  ApiUser,
  ChangePasswordInput,
  CreateUserInput,
  Role,
  UpdateUserInput,
} from './users.service.ts';

export { warehousesService, WAREHOUSE_SORT_KEYS } from './warehouses.service.ts';
export type {
  CreateWarehouseInput,
  ListWarehousesParams,
  UpdateWarehouseInput,
  Warehouse,
  WarehouseSortKey,
} from './warehouses.service.ts';

export { staffService, expensesService, STAFF_SORT_KEYS, EXPENSE_SORT_KEYS } from './staff.service.ts';
export type {
  CreateExpenseInput,
  CreateStaffInput,
  Expense,
  ExpenseFilters,
  ExpenseListResult,
  ExpenseSortKey,
  ListStaffParams,
  Staff,
  StaffSortKey,
  UpdateExpenseInput,
  UpdateStaffInput,
} from './staff.service.ts';

export { healthService } from './health.service.ts';
export type { HealthStatus } from './health.service.ts';

export { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from './pagination.ts';
export type { ListMeta, ListParams, Paginated } from './pagination.ts';

export { statsService } from './stats.service.ts';
export type * from './stats.service.ts';

export { auditService, AUDIT_ACTIONS, AUDIT_ENTITIES } from './audit.service.ts';
export type * from './audit.service.ts';
