/**
 * HTTP for the statistics dashboard: read the validated query, call the
 * service, return its result unwrapped. No SQL, no business rules.
 */

import type { Request, RequestHandler, Response } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';

import type { StatsLimitQuery, StatsQuery, StatsSeriesQuery } from '../schemas/stats.ts';
import * as statsService from '../services/statsService.ts';

type StatsRequest = Request<ParamsDictionary, unknown, unknown, StatsQuery>;
type LimitRequest = Request<ParamsDictionary, unknown, unknown, StatsLimitQuery>;
type SeriesRequest = Request<ParamsDictionary, unknown, unknown, StatsSeriesQuery>;

/**
 * Runs after the query is validated and before any handler: a filter naming a
 * client, supplier, type or staff member that does not exist is a 400 on that
 * field. Once per request, however many queries the handler then makes.
 *
 * The `any` type parameters are the same load-bearing choice requireRoot makes:
 * it sits on routes with two different parsed query types and reads only the
 * part they share.
 */
export const checkFilters: RequestHandler<any, any, any, any> = (req, _res, next) => {
  const filters = (req.query as StatsQuery | StatsSeriesQuery).filters;
  statsService.checkFilters(filters).then(() => next(), next);
};

/** GET /api/stats/dashboard -- overview + trend + by-type + top items + top clients. */
export async function getDashboard(req: StatsRequest, res: Response): Promise<void> {
  res.json(await statsService.dashboard(req.query));
}

/** GET /api/stats/overview */
export async function getOverview(req: StatsRequest, res: Response): Promise<void> {
  res.json(await statsService.overview(req.query));
}

/** GET /api/stats/sales-trend */
export async function getSalesTrend(req: StatsRequest, res: Response): Promise<void> {
  res.json(await statsService.salesTrend(req.query));
}

/** GET /api/stats/cash-flow */
export async function getCashFlow(req: StatsRequest, res: Response): Promise<void> {
  res.json(await statsService.cashFlow(req.query));
}

/** GET /api/stats/sales-by-type */
export async function getSalesByType(req: StatsRequest, res: Response): Promise<void> {
  res.json(await statsService.salesByType(req.query));
}

/** GET /api/stats/top-items */
export async function getTopItems(req: StatsRequest, res: Response): Promise<void> {
  res.json(await statsService.topItems(req.query));
}

/** GET /api/stats/top-clients */
export async function getTopClients(req: StatsRequest, res: Response): Promise<void> {
  res.json(await statsService.topClients(req.query));
}

/** GET /api/stats/debtors -- current, not period-bound. */
export async function getDebtors(req: LimitRequest, res: Response): Promise<void> {
  res.json(await statsService.debtors(req.query.limit));
}

/** GET /api/stats/purchases-by-supplier */
export async function getPurchasesBySupplier(req: StatsRequest, res: Response): Promise<void> {
  res.json(await statsService.purchasesBySupplier(req.query));
}

/** GET /api/stats/expenses-breakdown */
export async function getExpensesBreakdown(req: StatsRequest, res: Response): Promise<void> {
  res.json(await statsService.expensesBreakdown(req.query));
}

/** GET /api/stats/inventory -- current, not period-bound. */
export async function getInventory(req: LimitRequest, res: Response): Promise<void> {
  res.json(await statsService.inventory(req.query.limit));
}

/** GET /api/stats/series -- the requested metrics on one set of buckets. */
export async function getSeries(req: SeriesRequest, res: Response): Promise<void> {
  res.json(await statsService.series(req.query));
}

/** GET /api/stats/filters -- options for the four filter dropdowns. */
export async function getFilterOptions(_req: Request, res: Response): Promise<void> {
  res.json(await statsService.filterOptions());
}
