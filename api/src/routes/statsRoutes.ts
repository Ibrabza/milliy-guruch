import { Router } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';

import {
  checkFilters,
  getCashFlow,
  getDashboard,
  getDebtors,
  getExpensesBreakdown,
  getFilterOptions,
  getInventory,
  getOverview,
  getPurchasesBySupplier,
  getSalesByType,
  getSalesTrend,
  getSeries,
  getTopClients,
  getTopItems,
} from '../controllers/statsController.ts';
import { wrap } from '../middleware/asyncHandler.ts';
import { validate } from '../middleware/validate.ts';
import {
  statsLimitQuery,
  statsQuery,
  statsSeriesQuery,
  type StatsLimitQuery,
  type StatsQuery,
  type StatsSeriesQuery,
} from '../schemas/stats.ts';

const router = Router();

/**
 * ---------------------------------------------------------------------------
 * Who may read these
 * ---------------------------------------------------------------------------
 *
 * Admins only: users with the root permission. The gate is `requireRoot`
 * where this router is mounted (src/routes/index.ts), so every route here,
 * present and future, is covered. Most of the dashboard is profit, cost and
 * supplier figures, and the owner decided the statistics as a whole are theirs.
 *
 * Non-admins still see the client debt total, on the clients screen, computed
 * from the documents the snapshot already gives them.
 */

/**
 * Explicit generics for the parsed query -- see the note in staffRoutes.ts.
 *
 * Every period route validates the query's shape and then, against the
 * database, that any client_id / supplier_id / type_id / staff_id names a real
 * record (checkFilters).
 */
const period = validate<ParamsDictionary, unknown, unknown, StatsQuery>({ query: statsQuery });
const seriesQuery = validate<ParamsDictionary, unknown, unknown, StatsSeriesQuery>({
  query: statsSeriesQuery,
});
const limitOnly = validate<ParamsDictionary, unknown, unknown, StatsLimitQuery>({
  query: statsLimitQuery,
});

router.get('/dashboard', period, checkFilters, wrap(getDashboard));
router.get('/overview', period, checkFilters, wrap(getOverview));
router.get('/sales-trend', period, checkFilters, wrap(getSalesTrend));
router.get('/cash-flow', period, checkFilters, wrap(getCashFlow));
router.get('/sales-by-type', period, checkFilters, wrap(getSalesByType));
router.get('/top-items', period, checkFilters, wrap(getTopItems));
router.get('/top-clients', period, checkFilters, wrap(getTopClients));
router.get('/purchases-by-supplier', period, checkFilters, wrap(getPurchasesBySupplier));
router.get('/expenses-breakdown', period, checkFilters, wrap(getExpensesBreakdown));

// Every metric on one set of buckets, for a chart whose lines can be toggled.
router.get('/series', seriesQuery, checkFilters, wrap(getSeries));

// The options for the filter dropdowns. Takes no query.
router.get('/filters', wrap(getFilterOptions));

// Point-in-time: what is owed and what is on the shelf *now*. A date range
// would be accepted and ignored, which is worse than not offering one.
router.get('/debtors', limitOnly, wrap(getDebtors));
router.get('/inventory', limitOnly, wrap(getInventory));

export default router;
