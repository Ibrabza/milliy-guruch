import type { RequestHandler } from 'express';

import { hasRootPermission } from '../domain/user.ts';

/**
 * What the company paid for its goods is visible to admins only (users with
 * the root permission). Everyone else gets `0` in its place.
 *
 * Done once, on the way out, rather than in each controller: purchase prices
 * ride along in many responses (the snapshot, the items a sale returns, a
 * supplier's deliveries, the product catalogue), and a per-route redaction is
 * one forgotten route away from a leak. Hiding columns in the browser is not
 * enough — the figure would still be in the network tab.
 *
 * `0` rather than `null` or a missing key so the shapes stay the ones the API
 * documents; the screens never show these fields to a non-admin anyway.
 *
 * Recognised by shape, because a selling price is also called `price`:
 *   - an income (delivery): has `supplierId`, `qty` and `price` → `price`, `paidAtIncome`;
 *   - an item: has `unit`, `minQty` and `price` (price = last delivery's) → `price`;
 *   - a supplier balance or the suppliers' totals: has `totalToPay` →
 *     `totalToPay`, `totalPaid`, `balance` (what was bought from them, paid to
 *     them and is still owed: the first is a sum of purchase prices, and the
 *     other two give it back by addition);
 *   - anything: the catalogue's cost columns, by name.
 * A client's balance uses other keys (`totalTrade`, `debt`), so it is never
 * touched. A sale line (`itemId`, `qty`, `price`) matches none of these and is left alone.
 */
const COST_KEYS = new Set(['base_price', 'default_cost', 'unit_cost', 'total_cost', 'avg_cost']);

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value === null || typeof value !== 'object' || value instanceof Date) return value;

  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(source)) {
    out[key] = COST_KEYS.has(key) ? (typeof field === 'string' ? '0' : 0) : redact(field);
  }

  const isIncome = 'supplierId' in source && 'qty' in source && 'price' in source;
  const isItem = 'unit' in source && 'minQty' in source && 'price' in source;
  if (isIncome || isItem) out.price = 0;
  if (isIncome && 'paidAtIncome' in source) out.paidAtIncome = 0;
  if ('totalToPay' in source) {
    out.totalToPay = 0;
    if ('totalPaid' in source) out.totalPaid = 0;
    if ('balance' in source) out.balance = 0;
  }
  return out;
}

export const hidePurchaseCosts: RequestHandler = (req, res, next) => {
  if (req.user !== undefined && hasRootPermission(req.user)) return next();

  const json = res.json.bind(res);
  res.json = (body?: unknown) => json(redact(body));
  next();
};
