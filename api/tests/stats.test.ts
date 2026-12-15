import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent.js';

import { query } from '../src/db/pool.ts';
import { addDays, previousPeriod } from '../src/domain/stats.ts';
import { toIsoDate } from '../src/domain/wholesale.ts';
import { closeDatabase, createTestUser, loginAs, resetDatabase, sharedServer } from './helpers.ts';

after(closeDatabase);

/**
 * The statistics dashboard.
 *
 * One fixture for the whole file, built through the same endpoints the counter
 * uses so every figure below is checked against documents the other screens
 * would list. All arithmetic in the comments is the expected answer, worked by
 * hand -- if a number here changes, the definition changed.
 *
 * The period under test is March 2026. Around it sit documents that must NOT
 * count: a payment on 28 Feb, an expense on 1 Apr, and a cancelled sale.
 */

let client: TestAgent;
const ids = {
  rice: '',
  oil: '',
  sugar: '',
  grains: '',
  oils: '',
  clientA: '',
  clientB: '',
  clientC: '',
  clientD: '',
  supplierRice: '',
  supplierOil: '',
  staffX: '',
  staffY: '',
};

const MARCH = 'from=2026-03-01&to=2026-03-31';

async function ok(path: string) {
  const response = await client.get(path);
  assert.equal(response.status, 200, `${path}: ${response.text}`);
  return response.body;
}

async function post(path: string, body: object) {
  const response = await client.post(path).send(body);
  assert.equal(response.status, 201, `${path}: ${response.text}`);
  return response.body;
}

before(async () => {
  await resetDatabase();
  const root = await createTestUser({ email: 'root@stats.test', role: 'root_admin' });
  client = await loginAs(root);

  ids.grains = (await post('/api/wholesale/item-types', { name: 'Крупы' })).itemType.id;
  ids.oils = (await post('/api/wholesale/item-types', { name: 'Масло' })).itemType.id;
  ids.rice = (await post('/api/wholesale/items', { name: 'Рис', typeId: ids.grains, unit: 'кг' }))
    .item.id;
  ids.oil = (await post('/api/wholesale/items', { name: 'Масло подсолнечное', typeId: ids.oils, unit: 'л' }))
    .item.id;
  // Never delivered: its cost is unknown, which is the case costCoverage exists for.
  ids.sugar = (await post('/api/wholesale/items', { name: 'Сахар', typeId: ids.grains, unit: 'кг' }))
    .item.id;

  ids.supplierRice = (await post('/api/wholesale/suppliers', { name: 'Рисовый двор', phone: '1' }))
    .supplier.id;
  ids.supplierOil = (await post('/api/wholesale/suppliers', { name: 'Маслозавод', phone: '2' }))
    .supplier.id;

  // Rice: 100 @ 10 000 + 100 @ 12 000 -> weighted average 11 000.
  await post('/api/wholesale/incomes', {
    itemId: ids.rice, qty: 100, price: 10_000, date: '2026-03-01', supplierId: ids.supplierRice,
  });
  await post('/api/wholesale/incomes', {
    itemId: ids.rice, qty: 100, price: 12_000, date: '2026-03-05', supplierId: ids.supplierRice,
  });
  // Oil: 50 @ 20 000, 500 000 handed over on arrival.
  await post('/api/wholesale/incomes', {
    itemId: ids.oil, qty: 50, price: 20_000, date: '2026-03-02',
    supplierId: ids.supplierOil, paidAtIncome: 500_000,
  });

  ids.clientA = (await post('/api/wholesale/clients', { name: 'Алишер', phone: '10' })).client.id;
  ids.clientB = (await post('/api/wholesale/clients', { name: 'Бобур', phone: '11' })).client.id;
  ids.clientC = (await post('/api/wholesale/clients', { name: 'Валижон', phone: '12' })).client.id;
  ids.clientD = (await post('/api/wholesale/clients', { name: 'Гулнора', phone: '13' })).client.id;

  // Opening balances from the old books: C owes 600 000, D is 50 000 in credit.
  await query(`UPDATE customers SET opening_trade_total = 1000000, opening_paid = 400000 WHERE id = $1`, [ids.clientC]);
  await query(`UPDATE customers SET opening_paid = 50000 WHERE id = $1`, [ids.clientD]);

  // A: 10 kg rice @ 15 000 = 150 000 on 10 Mar, 50 000 paid at the till.
  await post('/api/wholesale/sales', {
    clientId: ids.clientA, date: '2026-03-10', paidAtSale: 50_000,
    items: [{ itemId: ids.rice, qty: 10, price: 15_000 }],
  });
  // B: 5 l oil @ 30 000 = 150 000 on 12 Mar, nothing paid.
  await post('/api/wholesale/sales', {
    clientId: ids.clientB, date: '2026-03-12', paidAtSale: 0,
    items: [{ itemId: ids.oil, qty: 5, price: 30_000 }],
  });
  // Cancelled: rung up and deleted. Must count nowhere.
  const cancelled = await post('/api/wholesale/sales', {
    clientId: ids.clientA, date: '2026-03-11', paidAtSale: 0,
    items: [{ itemId: ids.rice, qty: 3, price: 99_999 }],
  });
  const deleted = await client.delete(`/api/wholesale/sales/${cancelled.sale.id}`);
  assert.equal(deleted.status, 200, deleted.text);

  // An imported sale (0021): sugar, never delivered, so revenue with no cost.
  // B: 2 kg @ 40 000 = 80 000 on 15 Mar.
  const order = await query<{ id: string }>(
    `INSERT INTO sales_orders (customer_id, warehouse_id, status, order_date, created_by,
                               confirmed_at, imported_at)
     VALUES ($1, (SELECT id FROM warehouses LIMIT 1), 'confirmed', '2026-03-15', $2, now(), now())
     RETURNING id`,
    [ids.clientB, root.id],
  );
  await query(
    `INSERT INTO sales_order_lines (sales_order_id, line_number, product_id, quantity, unit_price)
     VALUES ($1, 1, $2, 2, 40000)`,
    [order.rows[0]?.id, ids.sugar],
  );

  // Payments: B 100 000 on 20 Mar; A 30 000 on 28 Feb (previous period).
  await post('/api/wholesale/payments', { clientId: ids.clientB, amount: 100_000, date: '2026-03-20' });
  await post('/api/wholesale/payments', { clientId: ids.clientA, amount: 30_000, date: '2026-02-28' });

  // 200 000 to the oil supplier on 21 Mar.
  await post('/api/wholesale/supplier-payments', {
    supplierId: ids.supplierOil, amount: 200_000, date: '2026-03-21',
  });

  ids.staffX = (await post('/api/staff', { full_name: 'Хасан' })).staff.id;
  ids.staffY = (await post('/api/staff', { full_name: 'Юсуф' })).staff.id;
  // On the last day of the period, and the first day after it.
  await post('/api/expenses', { staff_id: ids.staffX, title: 'Бензин', amount: 70_000, spent_on: '2026-03-31' });
  await post('/api/expenses', { staff_id: ids.staffY, title: 'Обед', amount: 30_000, spent_on: '2026-04-01' });

  // Oil: 45 left against a threshold of 50 -> low. Sugar: 0, no threshold -> out, not low.
  const minQty = await client.patch(`/api/wholesale/items/${ids.oil}/min-qty`).send({ minQty: 50 });
  assert.equal(minQty.status, 200, minQty.text);
});

describe('GET /api/stats/overview', () => {
  it('sums the period by the same rules as the screens', async () => {
    const body = await ok(`/api/stats/overview?${MARCH}`);
    const c = body.current;

    assert.deepEqual(body.period, { from: '2026-03-01', to: '2026-03-31', granularity: 'day' });
    // 150 000 + 150 000 + 80 000 imported; the cancelled 299 997 is excluded.
    assert.equal(c.revenue, 380_000);
    assert.equal(c.salesCount, 3);
    assert.equal(c.averageSale, 126_666.67);
    // 50 000 at the till + 100 000 standalone. The 28 Feb payment is outside.
    assert.equal(c.cashIn, 150_000);
    // 500 000 on delivery + 200 000 standalone.
    assert.equal(c.supplierPayments, 700_000);
    assert.equal(c.expenses, 70_000, 'the 31st is inside, the 1st of April is not');
    assert.equal(c.cashOut, 770_000);
    // 1 000 000 + 1 200 000 + 1 000 000.
    assert.equal(c.purchases, 3_200_000);
    // Rice 10 × 11 000 + oil 5 × 20 000. Sugar has no cost and is left out.
    assert.equal(c.cogs, 210_000);
    assert.equal(c.grossProfit, 90_000);
    assert.equal(c.grossMarginPct, 30);
    assert.equal(c.costCoveragePct, 78.95, '300 000 of 380 000 has a known cost');
    assert.equal(c.netProfit, 20_000);
    assert.equal(c.activeClients, 2);
  });

  it('compares against the equal-length period before', async () => {
    const body = await ok(`/api/stats/overview?${MARCH}`);
    assert.equal(body.previous.from, '2026-01-29');
    assert.equal(body.previous.to, '2026-02-28');
    assert.equal(body.previous.revenue, 0);
    assert.equal(body.previous.cashIn, 30_000);
    assert.equal(body.change.cashIn, 400, '150 000 against 30 000');
    assert.equal(body.change.revenue, null, 'no percentage change from zero');
  });

  it('reports balances that equal the balances screens', async () => {
    const body = await ok(`/api/stats/overview?${MARCH}`);
    const clients = await ok('/api/wholesale/clients/balances');
    const suppliers = await ok('/api/wholesale/suppliers');

    // A 70 000 + B 130 000 + C 600 000 opening; D's 50 000 credit kept apart.
    assert.equal(body.now.totalClientDebt, 800_000);
    assert.equal(body.now.totalClientDebt, clients.totals.debt);
    assert.equal(body.now.totalClientPrepayment, 50_000);
    assert.equal(body.now.totalClientPrepayment, clients.totals.prepayment);
    // Rice 2 200 000 + oil 1 000 000 − 700 000.
    assert.equal(body.now.totalSupplierPayable, 2_500_000);
    assert.equal(body.now.totalSupplierPayable, suppliers.totals.balance);
  });

  it('values stock at the current price and counts low stock', async () => {
    const body = await ok(`/api/stats/overview?${MARCH}`);
    // Rice 190 × 12 000 + oil 45 × 20 000.
    assert.equal(body.now.stockValue, 3_180_000);
    assert.equal(body.now.lowStockCount, 1);
  });

  it('is inclusive on both ends', async () => {
    const day = await ok('/api/stats/overview?from=2026-03-10&to=2026-03-10');
    assert.equal(day.current.revenue, 150_000);
    assert.equal(day.current.cashIn, 50_000);

    const last = await ok('/api/stats/overview?from=2026-03-31&to=2026-03-31');
    assert.equal(last.current.expenses, 70_000);
    const next = await ok('/api/stats/overview?from=2026-04-01&to=2026-04-01');
    assert.equal(next.current.expenses, 30_000);
  });
});

describe('GET /api/stats/sales-trend', () => {
  it('fills every day of the range, including the quiet ones', async () => {
    const body = await ok(`/api/stats/sales-trend?${MARCH}`);
    assert.equal(body.series.length, 31);
    assert.equal(body.series[0].bucket, '2026-03-01');
    assert.equal(body.series[30].bucket, '2026-03-31');
    assert.deepEqual(body.series[0], {
      bucket: '2026-03-01', revenue: 0, salesCount: 0, cashIn: 0, grossProfit: 0,
    });
    assert.deepEqual(body.series[9], {
      bucket: '2026-03-10', revenue: 150_000, salesCount: 1, cashIn: 50_000, grossProfit: 40_000,
    });
    // The imported sugar sale: revenue, no estimable profit.
    assert.equal(body.series[14].revenue, 80_000);
    assert.equal(body.series[14].grossProfit, 0);
    assert.equal(body.costCoveragePct, 78.95);
  });

  it('buckets by month and by ISO week', async () => {
    const monthly = await ok(`/api/stats/sales-trend?${MARCH}&granularity=month`);
    assert.deepEqual(monthly.series.map((p: { bucket: string }) => p.bucket), ['2026-03-01']);
    assert.equal(monthly.series[0].revenue, 380_000);
    assert.equal(monthly.series[0].grossProfit, 90_000);

    const weekly = await ok(`/api/stats/sales-trend?${MARCH}&granularity=week`);
    // 1 March 2026 is a Sunday; its week starts on Monday 23 February.
    assert.equal(weekly.series[0].bucket, '2026-02-23');
    assert.equal(weekly.series.at(-1).bucket, '2026-03-30');
    const total = weekly.series.reduce((sum: number, p: { revenue: number }) => sum + p.revenue, 0);
    assert.equal(total, 380_000);
  });

  it('defaults to the last 30 days by day', async () => {
    const body = await ok('/api/stats/sales-trend');
    const today = toIsoDate(new Date());
    assert.deepEqual(body.period, { from: addDays(today, -29), to: today, granularity: 'day' });
    assert.equal(body.series.length, 30);
  });

  it('switches to months past about two months', async () => {
    const body = await ok('/api/stats/sales-trend?from=2026-01-01&to=2026-06-30');
    assert.equal(body.period.granularity, 'month');
    assert.equal(body.series.length, 6);
  });
});

describe('GET /api/stats/cash-flow', () => {
  it('splits money in and out per bucket', async () => {
    const body = await ok(`/api/stats/cash-flow?${MARCH}`);
    assert.deepEqual(body.totals, {
      cashIn: 150_000, supplierPayments: 700_000, expenses: 70_000, net: -620_000,
    });
    assert.equal(body.series.length, 31);
    const day2 = body.series.find((p: { bucket: string }) => p.bucket === '2026-03-02');
    assert.deepEqual(day2, {
      bucket: '2026-03-02', cashIn: 0, supplierPayments: 500_000, expenses: 0, net: -500_000,
    });
  });
});

describe('GET /api/stats/sales-by-type', () => {
  it('shares revenue between item types', async () => {
    const body = await ok(`/api/stats/sales-by-type?${MARCH}`);
    assert.equal(body.total, 380_000);
    assert.deepEqual(body.types, [
      { id: ids.grains, name: 'Крупы', revenue: 230_000, sharePct: 60.53 },
      { id: ids.oils, name: 'Масло', revenue: 150_000, sharePct: 39.47 },
    ]);
  });

  it('returns an empty pie for an empty period', async () => {
    const body = await ok('/api/stats/sales-by-type?from=2025-01-01&to=2025-01-31');
    assert.equal(body.total, 0);
    assert.deepEqual(body.types, []);
  });
});

describe('GET /api/stats/top-items', () => {
  it('ranks by revenue, with unknown profit as null', async () => {
    const body = await ok(`/api/stats/top-items?${MARCH}`);
    assert.equal(body.sort, 'revenue');
    assert.deepEqual(
      body.items.map((i: { name: string; revenue: number; profit: number | null }) => [i.name, i.revenue, i.profit]),
      [
        ['Рис', 150_000, 40_000],
        ['Масло подсолнечное', 150_000, 50_000],
        ['Сахар', 80_000, null],
      ],
    );
    assert.equal(body.items[0].unit, 'кг');
    assert.equal(body.items[0].qty, 10);
  });

  it('sorts by profit with the unknown last, and honours limit', async () => {
    const body = await ok(`/api/stats/top-items?${MARCH}&sort=profit&limit=2`);
    assert.deepEqual(body.items.map((i: { name: string }) => i.name), ['Масло подсолнечное', 'Рис']);
    const all = await ok(`/api/stats/top-items?${MARCH}&sort=profit`);
    assert.equal(all.items.at(-1).name, 'Сахар');
  });
});

describe('GET /api/stats/top-clients', () => {
  it('ranks by period revenue and carries the current debt', async () => {
    const body = await ok(`/api/stats/top-clients?${MARCH}`);
    assert.deepEqual(body.clients, [
      { id: ids.clientB, name: 'Бобур', revenue: 230_000, salesCount: 2, debt: 130_000, prepayment: 0 },
      { id: ids.clientA, name: 'Алишер', revenue: 150_000, salesCount: 1, debt: 70_000, prepayment: 0 },
    ]);
  });
});

describe('GET /api/stats/debtors', () => {
  it('lists current debtors, biggest first, with the dates that matter', async () => {
    const body = await ok('/api/stats/debtors');
    assert.equal(body.totalDebt, 800_000);
    assert.equal(body.debtorCount, 3);
    assert.deepEqual(
      body.debtors.map((d: { name: string; debt: number; lastSaleDate: string | null; lastPaymentDate: string | null }) =>
        [d.name, d.debt, d.lastSaleDate, d.lastPaymentDate]),
      [
        ['Валижон', 600_000, null, null],
        ['Бобур', 130_000, '2026-03-15', '2026-03-20'],
        ['Алишер', 70_000, '2026-03-10', '2026-03-10'],
      ],
      'the cancelled 11 Mar sale is not A\'s last sale',
    );
  });

  it('ages the debt by days since the last payment', async () => {
    const body = await ok('/api/stats/debtors?limit=1');
    assert.equal(body.debtors.length, 1, 'limit applies to the list');
    const byBucket = Object.fromEntries(
      body.aging.map((a: { bucket: string; count: number; amount: number }) => [a.bucket, [a.count, a.amount]]),
    );
    // The fixture's payments are from March 2026; by the time this runs they
    // are more than 90 days old. The aging covers every debtor, not the page.
    assert.deepEqual(byBucket, {
      '0-30': [0, 0],
      '31-60': [0, 0],
      '61-90': [0, 0],
      '90+': [2, 200_000],
      never: [1, 600_000],
    });
  });
});

describe('GET /api/stats/purchases-by-supplier', () => {
  it('shares delivery cost between suppliers and shows what is owed', async () => {
    const body = await ok(`/api/stats/purchases-by-supplier?${MARCH}`);
    assert.equal(body.total, 3_200_000);
    assert.equal(body.totalPayable, 2_500_000);
    assert.deepEqual(body.suppliers, [
      { id: ids.supplierRice, name: 'Рисовый двор', purchases: 2_200_000, sharePct: 68.75, payable: 2_200_000 },
      { id: ids.supplierOil, name: 'Маслозавод', purchases: 1_000_000, sharePct: 31.25, payable: 300_000 },
    ]);
  });

  it('keeps suppliers with a balance but no deliveries in the period', async () => {
    const body = await ok('/api/stats/purchases-by-supplier?from=2026-03-03&to=2026-03-04');
    assert.equal(body.total, 0);
    assert.deepEqual(
      body.suppliers.map((s: { name: string; purchases: number; payable: number }) => [s.name, s.purchases, s.payable]),
      [
        ['Рисовый двор', 0, 2_200_000],
        ['Маслозавод', 0, 300_000],
      ],
    );
  });

  it('dates a delivery by the day it was entered for', async () => {
    const body = await ok('/api/stats/purchases-by-supplier?from=2026-03-05&to=2026-03-05');
    assert.equal(body.total, 1_200_000);
  });
});

describe('GET /api/stats/expenses-breakdown', () => {
  it('splits expenses by staff and over time', async () => {
    const body = await ok(`/api/stats/expenses-breakdown?${MARCH}`);
    assert.equal(body.total, 70_000);
    assert.deepEqual(body.byStaff, [
      { id: ids.staffX, name: 'Хасан', amount: 70_000, count: 1, sharePct: 100 },
    ]);
    assert.equal(body.series.length, 31);
    assert.deepEqual(body.series.at(-1), { bucket: '2026-03-31', amount: 70_000 });

    const both = await ok('/api/stats/expenses-breakdown?from=2026-03-01&to=2026-04-30&granularity=month');
    assert.deepEqual(both.series, [
      { bucket: '2026-03-01', amount: 70_000 },
      { bucket: '2026-04-01', amount: 30_000 },
    ]);
    assert.equal(both.total, 100_000);
  });
});

describe('GET /api/stats/inventory', () => {
  it('values stock by type and lists what is running low', async () => {
    const body = await ok('/api/stats/inventory');
    assert.equal(body.totalValue, 3_180_000);
    assert.deepEqual(body.counts, { totalItems: 3, lowStock: 1, outOfStock: 1 });
    assert.deepEqual(body.byType, [
      { id: ids.grains, name: 'Крупы', value: 2_280_000, itemCount: 2, sharePct: 71.7 },
      { id: ids.oils, name: 'Масло', value: 900_000, itemCount: 1, sharePct: 28.3 },
    ]);
    assert.deepEqual(body.lowStock, [
      { id: ids.oil, name: 'Масло подсолнечное', unit: 'л', quantity: 45, minQty: 50 },
    ]);
  });
});

describe('GET /api/stats/dashboard', () => {
  it('is the individual endpoints in one response', async () => {
    const body = await ok(`/api/stats/dashboard?${MARCH}`);
    assert.deepEqual(body.overview, await ok(`/api/stats/overview?${MARCH}`));
    assert.deepEqual(body.salesTrend, await ok(`/api/stats/sales-trend?${MARCH}`));
    assert.deepEqual(body.salesByType, await ok(`/api/stats/sales-by-type?${MARCH}`));
    assert.deepEqual(body.topItems, await ok(`/api/stats/top-items?${MARCH}`));
    assert.deepEqual(body.topClients, await ok(`/api/stats/top-clients?${MARCH}`));
  });
});

describe('query validation', () => {
  const bad: [string, string][] = [
    ['from after to', 'from=2026-03-31&to=2026-03-01'],
    ['a date that does not exist', 'from=2026-02-31&to=2026-03-31'],
    ['a malformed date', 'from=31.03.2026'],
    ['a range over five years', 'from=2020-01-01&to=2026-01-01'],
    ['an unknown granularity', 'granularity=year'],
    ['a limit over the ceiling', 'limit=51'],
    ['a zero limit', 'limit=0'],
  ];

  for (const [what, qs] of bad) {
    it(`rejects ${what} with 400`, async () => {
      const response = await client.get(`/api/stats/sales-trend?${qs}`);
      assert.equal(response.status, 400, response.text);
      assert.equal(response.body.error.code, 'bad_request');
    });
  }

  it('rejects a bad sort on top-items', async () => {
    const response = await client.get('/api/stats/top-items?sort=name');
    assert.equal(response.status, 400);
  });

  it('works out the previous period for odd lengths', () => {
    assert.deepEqual(previousPeriod('2026-03-01', '2026-03-01'), { from: '2026-02-28', to: '2026-02-28' });
    assert.deepEqual(previousPeriod('2024-03-01', '2024-03-31'), { from: '2024-01-30', to: '2024-02-29' });
  });
});

describe('access', () => {
  it('refuses every stats endpoint without a session', async () => {
    for (const path of [
      'dashboard', 'overview', 'sales-trend', 'cash-flow', 'sales-by-type', 'top-items',
      'top-clients', 'debtors', 'purchases-by-supplier', 'expenses-breakdown', 'inventory',
    ]) {
      const response = await request(sharedServer()).get(`/api/stats/${path}`);
      assert.equal(response.status, 401, path);
    }
  });

  it('is for admins only: an accountant gets 403 on every route', async () => {
    const accountant = await createTestUser({ email: 'acc@stats.test', role: 'accountant' });
    const session = await loginAs(accountant);
    for (const url of [
      `/api/stats/overview?${MARCH}`,
      `/api/stats/series?metrics=revenue&${MARCH}`,
      '/api/stats/debtors',
      '/api/stats/inventory',
      '/api/stats/filters',
    ]) {
      const response = await session.get(url);
      assert.equal(response.status, 403, `${url}: ${response.text}`);
    }
  });

  it('is denied to a root_admin without the root permission', async () => {
    const admin = await createTestUser({ email: 'noroot@stats.test', role: 'root_admin', isRoot: false });
    const session = await loginAs(admin);
    const response = await session.get(`/api/stats/overview?${MARCH}`);
    assert.equal(response.status, 403, response.text);
  });
});

/* ── filters ──────────────────────────────────────────────────────────────
   The same March fixture, narrowed. Every expected figure is worked from the
   documents listed in the `before` hook at the top of this file.
   ───────────────────────────────────────────────────────────────────────── */

/** PeriodFigures keys and the filters FILTERS_BY_METRIC says apply to each. */
const APPLIES: Record<string, string[]> = {
  revenue: ['client_id', 'type_id'],
  salesCount: ['client_id', 'type_id'],
  averageSale: ['client_id', 'type_id'],
  cogs: ['client_id', 'type_id'],
  grossProfit: ['client_id', 'type_id'],
  grossMarginPct: ['client_id', 'type_id'],
  costCoveragePct: ['client_id', 'type_id'],
  activeClients: ['client_id', 'type_id'],
  cashIn: ['client_id'],
  supplierPayments: ['supplier_id'],
  expenses: ['staff_id'],
  cashOut: ['supplier_id', 'staff_id'],
  purchases: ['supplier_id', 'type_id'],
  netProfit: ['client_id', 'type_id', 'staff_id'],
};

describe('stats filters', () => {
  it('client_id narrows sales, cash in and the client balance, and leaves the rest', async () => {
    const body = await ok(`/api/stats/overview?${MARCH}&client_id=${ids.clientA}`);
    const c = body.current;
    assert.equal(c.revenue, 150_000);
    assert.equal(c.salesCount, 1);
    assert.equal(c.cashIn, 50_000, 'the till payment; the 28 Feb one is outside');
    assert.equal(c.cogs, 110_000);
    assert.equal(c.grossProfit, 40_000);
    assert.equal(c.activeClients, 1);
    // Not the client's: unchanged, not zero.
    assert.equal(c.expenses, 70_000);
    assert.equal(c.purchases, 3_200_000);
    assert.equal(c.supplierPayments, 700_000);
    // Derived: the client's gross profit minus all expenses.
    assert.equal(c.netProfit, -30_000);
    assert.equal(body.previous.cashIn, 30_000, 'the previous period is filtered too');
    assert.equal(body.now.totalClientDebt, 70_000);
    assert.equal(body.now.totalClientPrepayment, 0);
    assert.equal(body.now.totalSupplierPayable, 2_500_000);

    assert.deepEqual(body.appliedFilters.requested, { client_id: ids.clientA });
    assert.deepEqual(body.appliedFilters.byMetric.revenue, ['client_id']);
    assert.deepEqual(body.appliedFilters.byMetric.expenses, []);
    assert.deepEqual(body.appliedFilters.byMetric.netProfit, ['client_id']);
    assert.deepEqual(body.appliedFilters.byMetric.totalSupplierPayable, []);
  });

  it('a client in credit shows the credit, not a debt', async () => {
    const body = await ok(`/api/stats/overview?${MARCH}&client_id=${ids.clientD}`);
    assert.equal(body.now.totalClientDebt, 0);
    assert.equal(body.now.totalClientPrepayment, 50_000);
  });

  it('type_id narrows sale and delivery lines and stock', async () => {
    const body = await ok(`/api/stats/overview?${MARCH}&type_id=${ids.grains}`);
    const c = body.current;
    // Rice 150 000 + the imported sugar 80 000.
    assert.equal(c.revenue, 230_000);
    assert.equal(c.salesCount, 2);
    assert.equal(c.costCoveragePct, 65.22, '150 000 of 230 000 has a known cost');
    assert.equal(c.purchases, 2_200_000);
    assert.equal(c.cashIn, 150_000, 'payments are not per item');
    assert.equal(c.supplierPayments, 700_000);
    // Rice 190 × 12 000; sugar has none.
    assert.equal(body.now.stockValue, 2_280_000);
    assert.equal(body.now.lowStockCount, 0, 'oil is the low one');
  });

  it('supplier_id narrows deliveries, supplier payments and the payable -- not revenue', async () => {
    const oil = await ok(`/api/stats/overview?${MARCH}&supplier_id=${ids.supplierOil}`);
    assert.equal(oil.current.purchases, 1_000_000);
    assert.equal(oil.current.supplierPayments, 700_000);
    assert.equal(oil.current.cashOut, 770_000);
    assert.equal(oil.current.revenue, 380_000, 'stock is fungible; sales are not attributed to suppliers');
    assert.equal(oil.now.totalSupplierPayable, 300_000);

    const rice = await ok(`/api/stats/overview?${MARCH}&supplier_id=${ids.supplierRice}`);
    assert.equal(rice.current.purchases, 2_200_000);
    assert.equal(rice.current.supplierPayments, 0);
    assert.equal(rice.now.totalSupplierPayable, 2_200_000);
  });

  it('staff_id narrows expenses only', async () => {
    const x = await ok(`/api/stats/overview?${MARCH}&staff_id=${ids.staffX}`);
    assert.equal(x.current.expenses, 70_000);
    const y = await ok(`/api/stats/overview?${MARCH}&staff_id=${ids.staffY}`);
    assert.equal(y.current.expenses, 0);
    assert.equal(y.current.netProfit, 90_000, 'gross profit minus Yusuf\'s (zero) March expenses');
    assert.equal(y.current.revenue, 380_000);
  });

  it('a filter that does not apply leaves every such figure exactly as unfiltered', async () => {
    const plain = (await ok(`/api/stats/overview?${MARCH}`)).current;
    const filters: Record<string, string> = {
      client_id: ids.clientB,
      supplier_id: ids.supplierOil,
      type_id: ids.oils,
      staff_id: ids.staffY,
    };
    for (const [key, value] of Object.entries(filters)) {
      const body = await ok(`/api/stats/overview?${MARCH}&${key}=${value}`);
      for (const [metric, applies] of Object.entries(APPLIES)) {
        if (applies.includes(key)) {
          assert.deepEqual(body.appliedFilters.byMetric[metric], [key], `${metric} reflects ${key}`);
        } else {
          assert.equal(body.current[metric], plain[metric], `${metric} must ignore ${key}`);
          assert.deepEqual(body.appliedFilters.byMetric[metric], [], `${metric} reports ${key} as not applied`);
        }
      }
    }
  });

  it('combines filters with AND', async () => {
    const none = await ok(`/api/stats/overview?${MARCH}&client_id=${ids.clientA}&type_id=${ids.oils}`);
    assert.equal(none.current.revenue, 0);
    const some = await ok(`/api/stats/overview?${MARCH}&client_id=${ids.clientB}&type_id=${ids.oils}`);
    assert.equal(some.current.revenue, 150_000);
  });

  it('narrows the other period endpoints the same way', async () => {
    const trend = await ok(`/api/stats/sales-trend?${MARCH}&client_id=${ids.clientA}`);
    assert.equal(trend.series[9].revenue, 150_000);
    assert.equal(trend.series[11].revenue, 0, "B's sale on the 12th is not A's");
    assert.equal(trend.series[19].cashIn, 0, "B's payment on the 20th is not A's");

    const flow = await ok(`/api/stats/cash-flow?${MARCH}&supplier_id=${ids.supplierRice}`);
    assert.equal(flow.totals.supplierPayments, 0);
    assert.equal(flow.totals.cashIn, 150_000);

    const byType = await ok(`/api/stats/sales-by-type?${MARCH}&client_id=${ids.clientA}`);
    assert.deepEqual(byType.types.map((t: { id: string; revenue: number }) => [t.id, t.revenue]), [[ids.grains, 150_000]]);

    const items = await ok(`/api/stats/top-items?${MARCH}&type_id=${ids.oils}`);
    assert.deepEqual(items.items.map((i: { name: string }) => i.name), ['Масло подсолнечное']);

    const clients = await ok(`/api/stats/top-clients?${MARCH}&type_id=${ids.oils}`);
    assert.deepEqual(clients.clients.map((c: { id: string; revenue: number }) => [c.id, c.revenue]), [[ids.clientB, 150_000]]);

    const bySupplier = await ok(`/api/stats/purchases-by-supplier?${MARCH}&supplier_id=${ids.supplierOil}`);
    assert.equal(bySupplier.total, 1_000_000);
    assert.equal(bySupplier.totalPayable, 300_000);
    assert.deepEqual(bySupplier.suppliers.map((s: { id: string }) => s.id), [ids.supplierOil]);

    const expenses = await ok(`/api/stats/expenses-breakdown?from=2026-03-01&to=2026-04-30&staff_id=${ids.staffY}`);
    assert.equal(expenses.total, 30_000);
    assert.deepEqual(expenses.byStaff.map((s: { id: string }) => s.id), [ids.staffY]);

    const dashboard = await ok(`/api/stats/dashboard?${MARCH}&client_id=${ids.clientA}`);
    assert.equal(dashboard.overview.current.revenue, 150_000);
    assert.deepEqual(dashboard.appliedFilters.requested, { client_id: ids.clientA });
  });

  it('reports no filters when none were given', async () => {
    const body = await ok(`/api/stats/overview?${MARCH}`);
    assert.deepEqual(body.appliedFilters.requested, {});
    assert.deepEqual(body.appliedFilters.byMetric.revenue, []);
  });

  it('rejects an id naming nothing with 400 on that field', async () => {
    for (const key of ['client_id', 'supplier_id', 'type_id', 'staff_id']) {
      const response = await client.get(`/api/stats/overview?${MARCH}&${key}=999999`);
      assert.equal(response.status, 400, key);
      assert.equal(response.body.error.code, 'unknown_reference');
      assert.equal(response.body.error.field, key);
    }
    const series = await client.get(`/api/stats/series?${MARCH}&client_id=999999`);
    assert.equal(series.status, 400);
  });

  it('rejects a malformed id with 400', async () => {
    const response = await client.get(`/api/stats/overview?${MARCH}&client_id=abc`);
    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'bad_request');
  });
});

/* ── /api/stats/series ──────────────────────────────────────────────────── */

describe('GET /api/stats/series', () => {
  before(async () => {
    // A supplier we have overpaid by 100 000 -- the case where the positive-only
    // supplierDebt and the netted supplierNetPayable part ways. Added here, after
    // the blocks above, so their totals are untouched.
    await query(
      `INSERT INTO suppliers (code, name, opening_paid) VALUES ('OVERPAID', 'Переплата', 100000)`,
    );
  });

  type Series = { buckets: string[]; series: Record<string, number[]>; meta: Record<string, any> };
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const at = (body: Series, metric: string, bucket: string) =>
    body.series[metric]?.[body.buckets.indexOf(bucket)];

  it('returns every metric on one gap-filled set of buckets by default', async () => {
    const body: Series = await ok(`/api/stats/series?${MARCH}`);
    assert.equal(body.buckets.length, 31);
    assert.equal(body.buckets[0], '2026-03-01');
    assert.equal(body.buckets[30], '2026-03-31');
    assert.deepEqual(Object.keys(body.series), [
      'revenue', 'grossProfit', 'netProfit', 'cashIn', 'cashOut', 'purchases',
      'supplierPayments', 'expenses', 'clientDebt', 'supplierDebt', 'supplierNetPayable',
    ]);
    for (const values of Object.values(body.series)) assert.equal(values.length, 31);
    assert.equal(at(body, 'revenue', '2026-03-03'), 0, 'a quiet day is a zero, not a gap');
    assert.deepEqual(body.meta.revenue, { kind: 'flow', unit: 'money', label: 'Выручка' });
    assert.equal(body.meta.clientDebt.kind, 'balance');
    assert.equal(body.meta.clientDebt.label, 'Долг клиентов');
  });

  it('flow series sum to the overview figures', async () => {
    const body: Series = await ok(`/api/stats/series?${MARCH}`);
    const c = (await ok(`/api/stats/overview?${MARCH}`)).current;
    for (const metric of ['revenue', 'grossProfit', 'netProfit', 'cashIn', 'cashOut', 'purchases', 'supplierPayments', 'expenses']) {
      assert.equal(sum(body.series[metric] ?? []), c[metric], metric);
    }
    assert.equal(at(body, 'purchases', '2026-03-05'), 1_200_000);
    assert.equal(at(body, 'netProfit', '2026-03-31'), -70_000);
    assert.equal((body as any).costCoveragePct, 78.95);
  });

  it('client debt is the balance at the end of each bucket, per client, never netted', async () => {
    const body: Series = await ok(`/api/stats/series?${MARCH}&metrics=clientDebt`);
    // 9 Mar: A is 30 000 in credit (paid 28 Feb), C owes 600 000 from the old
    // books, D is 50 000 in credit. Netting would say 520 000.
    assert.equal(at(body, 'clientDebt', '2026-03-09'), 600_000);
    // 10 Mar: A's 150 000 sale less 50 000 at the till and the 30 000 credit.
    assert.equal(at(body, 'clientDebt', '2026-03-10'), 670_000);
    assert.equal(at(body, 'clientDebt', '2026-03-12'), 820_000);
    assert.equal(at(body, 'clientDebt', '2026-03-15'), 900_000);
    assert.equal(at(body, 'clientDebt', '2026-03-20'), 800_000);
    assert.equal(at(body, 'clientDebt', '2026-03-31'), 800_000);
  });

  it('the bucket ending today equals the balances screens', async () => {
    const today = toIsoDate(new Date());
    const body: Series = await ok(`/api/stats/series?from=2026-03-01&to=${today}&granularity=month`);
    const clients = await ok('/api/wholesale/clients/balances');
    const suppliers = await ok('/api/wholesale/suppliers');

    assert.equal(body.series.clientDebt?.at(-1), clients.totals.debt);
    assert.equal(body.series.clientDebt?.at(-1), 800_000);
    assert.equal(body.series.supplierNetPayable?.at(-1), suppliers.totals.balance);
    assert.equal(body.series.supplierNetPayable?.at(-1), 2_400_000);
    // The overpaid supplier does not offset what the other two are owed.
    assert.equal(body.series.supplierDebt?.at(-1), 2_500_000);
  });

  it('balances are filtered by their party, and a credit is not a debt', async () => {
    const b: Series = await ok(`/api/stats/series?${MARCH}&metrics=clientDebt&client_id=${ids.clientB}`);
    assert.equal(at(b, 'clientDebt', '2026-03-31'), 130_000);
    const d: Series = await ok(`/api/stats/series?${MARCH}&metrics=clientDebt&client_id=${ids.clientD}`);
    assert.ok(d.series.clientDebt?.every((v) => v === 0));

    const oil: Series = await ok(`/api/stats/series?${MARCH}&metrics=supplierDebt,supplierNetPayable&supplier_id=${ids.supplierOil}`);
    assert.equal(at(oil, 'supplierDebt', '2026-03-01'), 0, 'before the oil arrived');
    assert.equal(at(oil, 'supplierDebt', '2026-03-02'), 500_000, '1 000 000 less 500 000 on arrival');
    assert.equal(at(oil, 'supplierDebt', '2026-03-31'), 300_000);
  });

  it('ignored filters leave a series unchanged', async () => {
    const plain: Series = await ok(`/api/stats/series?${MARCH}`);
    const byStaff: Series = await ok(`/api/stats/series?${MARCH}&staff_id=${ids.staffY}`);
    for (const metric of ['revenue', 'grossProfit', 'cashIn', 'purchases', 'supplierPayments', 'clientDebt', 'supplierDebt']) {
      assert.deepEqual(byStaff.series[metric], plain.series[metric], metric);
    }
    assert.equal(sum(byStaff.series.expenses ?? []), 0);

    const byClient = await ok(`/api/stats/series?${MARCH}&client_id=${ids.clientA}`);
    assert.deepEqual(byClient.series.expenses, plain.series.expenses);
    assert.deepEqual(byClient.series.supplierDebt, plain.series.supplierDebt);
    assert.equal(sum(byClient.series.revenue), 150_000);
    assert.deepEqual(byClient.appliedFilters.byMetric.revenue, ['client_id']);
    assert.deepEqual(byClient.appliedFilters.byMetric.expenses, []);
    assert.deepEqual(byClient.appliedFilters.byMetric.clientDebt, ['client_id']);
  });

  it('buckets by week and month on the same rules', async () => {
    const weekly: Series = await ok(`/api/stats/series?${MARCH}&granularity=week&metrics=revenue,clientDebt`);
    assert.equal(weekly.buckets[0], '2026-02-23');
    assert.equal(weekly.buckets.at(-1), '2026-03-30');
    assert.equal(sum(weekly.series.revenue ?? []), 380_000);
    // The week of 23 Feb ends 1 Mar: same as 9 Mar's figure, nothing moved.
    assert.equal(weekly.series.clientDebt?.[0], 600_000);
    assert.equal(weekly.series.clientDebt?.at(-1), 800_000);

    const monthly: Series = await ok('/api/stats/series?from=2026-02-01&to=2026-04-30&granularity=month&metrics=clientDebt,expenses');
    assert.deepEqual(monthly.buckets, ['2026-02-01', '2026-03-01', '2026-04-01']);
    assert.deepEqual(monthly.series.expenses, [0, 70_000, 30_000]);
    // End of February: only C's opening debt (A and D are in credit).
    assert.deepEqual(monthly.series.clientDebt, [600_000, 800_000, 800_000]);
  });

  it('returns only the metrics asked for, in the order asked', async () => {
    const body: Series = await ok(`/api/stats/series?${MARCH}&metrics=expenses,%20revenue,expenses`);
    assert.deepEqual(Object.keys(body.series), ['expenses', 'revenue']);
    assert.deepEqual(Object.keys(body.meta), ['expenses', 'revenue']);
    assert.deepEqual(Object.keys((body as any).appliedFilters.byMetric), ['expenses', 'revenue']);
  });

  it('validates metrics and the period', async () => {
    const bad = await client.get(`/api/stats/series?${MARCH}&metrics=revenue,profit`);
    assert.equal(bad.status, 400);
    assert.match(bad.body.error.message + JSON.stringify(bad.body.error.details ?? ''), /profit/);
    assert.equal((await client.get('/api/stats/series?from=2026-03-31&to=2026-03-01')).status, 400);
    assert.equal((await client.get('/api/stats/series?granularity=year')).status, 400);
    const empty: Series = await ok(`/api/stats/series?${MARCH}&metrics=`);
    assert.equal(Object.keys(empty.series).length, 11, 'empty means all');
  });

  it('needs a session', async () => {
    assert.equal((await request(sharedServer()).get('/api/stats/series')).status, 401);
    assert.equal((await request(sharedServer()).get('/api/stats/filters')).status, 401);
  });
});

describe('GET /api/stats/filters', () => {
  it('lists the current clients, suppliers, item types and staff', async () => {
    await query(`INSERT INTO customers (code, name, deleted_at) VALUES ('GONE', 'Архивный', now())`);
    const body = await ok('/api/stats/filters');
    assert.deepEqual(body.clients.map((c: { name: string }) => c.name), ['Алишер', 'Бобур', 'Валижон', 'Гулнора']);
    assert.deepEqual(body.clients[0], { id: ids.clientA, name: 'Алишер' });
    assert.deepEqual(body.itemTypes.map((t: { id: string }) => t.id), [ids.grains, ids.oils]);
    assert.deepEqual(body.staff.map((s: { name: string }) => s.name), ['Хасан', 'Юсуф']);
    assert.ok(body.suppliers.some((s: { id: string }) => s.id === ids.supplierOil));
  });

  it('still accepts a retired client as a filter', async () => {
    const gone = await query<{ id: string }>(`SELECT id FROM customers WHERE code = 'GONE'`);
    const response = await client.get(`/api/stats/overview?${MARCH}&client_id=${gone.rows[0]?.id}`);
    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.current.revenue, 0);
  });
});
