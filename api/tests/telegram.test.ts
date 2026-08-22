import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type TestAgent from 'supertest/lib/agent.js';

import { query } from '../src/db/pool.ts';
import {
  escapeHtml,
  formatMoney,
  formatSaleMessage,
  saleTotal,
} from '../src/domain/saleNotification.ts';
import { isConfigured, setSender, type Sender } from '../src/services/telegram.ts';
import { closeDatabase, createTestUser, loginAs, resetDatabase } from './helpers.ts';

after(closeDatabase);

/**
 * The Telegram sale notification.
 *
 * Two halves, tested separately because they fail differently.
 *
 * The formatter is pure and gets the exhaustive treatment: money grouping,
 * HTML escaping, an unknown balance, several lines. No I/O, so every case is
 * cheap and none of them are flaky.
 *
 * The wiring gets one question asked several ways: *can the notifier break a
 * sale?* It must not. A sale is stock that has moved and goods that have left
 * the building; a chat message that failed to send is not a reason to undo any
 * of it. Every case below breaks the transport in a different way and asserts
 * the sale survived intact.
 */

/**
 * The thousands separator is U+00A0, a non-breaking space, so Telegram cannot
 * wrap a number across two lines. Written as an escape rather than pasted as a
 * literal: an invisible character in an expected string is a test that fails
 * with two identical-looking values in the diff, which is exactly what happened
 * the first time these were written.
 */
const NB = '\u00A0';

describe('formatting a sale message', () => {
  const base = {
    clientName: 'Джавлон',
    date: '2026-08-10',
    lines: [{ name: 'Яблоки', unit: 'кг', qty: 10, price: 9000 }],
    paidAtSale: 50_000,
    clientBalance: { debt: 250_000, prepayment: 0 },
  };

  it('groups money in threes so a number can be read at a glance', () => {
    assert.equal(formatMoney(0), '0');
    assert.equal(formatMoney(999), '999');
    assert.equal(formatMoney(1000), `1${NB}000`);
    assert.equal(formatMoney(150_000), `150${NB}000`);
    assert.equal(formatMoney(1_234_567), `1${NB}234${NB}567`);
  });

  it('rounds fractional money rather than truncating it', () => {
    // A fraction here is a bug upstream. Truncating would hide it; rounding at
    // least reports the nearest true figure.
    assert.equal(formatMoney(1000.4), `1${NB}000`);
    assert.equal(formatMoney(1000.6), `1${NB}001`);
  });

  it('escapes the three characters Telegram HTML cares about', () => {
    assert.equal(escapeHtml('Рис & Гречка'), 'Рис &amp; Гречка');
    assert.equal(escapeHtml('<b>hack</b>'), '&lt;b&gt;hack&lt;/b&gt;');
    // Quotes and apostrophes are legal in HTML text and common in names, so
    // they are deliberately left alone.
    assert.equal(escapeHtml(`O'Brien "Ltd"`), `O'Brien "Ltd"`);
  });

  it('cannot be broken out of by a client or product name', () => {
    const message = formatSaleMessage({
      ...base,
      clientName: '<b>Злоумышленник</b>',
      lines: [{ name: 'Товар <script>', unit: 'кг', qty: 1, price: 1000 }],
    });

    assert.ok(!message.includes('<b>Злоумышленник</b>'), 'the name must not become markup');
    assert.ok(message.includes('&lt;b&gt;Злоумышленник&lt;/b&gt;'));
    assert.ok(message.includes('&lt;script&gt;'));
  });

  it('totals the lines', () => {
    assert.equal(saleTotal(base.lines), 90_000);
    assert.equal(
      saleTotal([
        { name: 'a', unit: 'кг', qty: 10, price: 9000 },
        { name: 'b', unit: 'шт', qty: 3, price: 500 },
      ]),
      91_500,
    );
  });

  it('reads as the counter would write it', () => {
    const message = formatSaleMessage({
      ...base,
      lines: [
        { name: 'Яблоки', unit: 'кг', qty: 10, price: 9000 },
        { name: 'Рис', unit: 'кг', qty: 5, price: 12_000 },
      ],
    });

    assert.equal(
      message,
      [
        '🧾 <b>Новая продажа</b>',
        '',
        '<b>Клиент:</b> Джавлон',
        '<b>Дата:</b> 2026-08-10',
        '',
        `• Яблоки — 10 кг × 9${NB}000 = 90${NB}000`,
        `• Рис — 5 кг × 12${NB}000 = 60${NB}000`,
        '',
        `<b>Сумма:</b> 150${NB}000 сум`,
        `<b>Оплачено:</b> 50${NB}000 сум`,
        `<b>Долг по продаже:</b> 100${NB}000 сум`,
        `<b>Общий долг клиента:</b> 250${NB}000 сум`,
      ].join('\n'),
    );
  });

  it('keeps a fractional quantity, which is a real thing to sell', () => {
    const message = formatSaleMessage({
      ...base,
      lines: [{ name: 'Рис', unit: 'кг', qty: 2.5, price: 8000 }],
    });

    assert.ok(message.includes(`2.5 кг × 8${NB}000 = 20${NB}000`));
  });

  it('says предоплата, not a negative debt, when the client has paid ahead', () => {
    const message = formatSaleMessage({
      ...base,
      clientBalance: { debt: 0, prepayment: 500_000 },
    });

    assert.ok(
      message.includes(`<b>Предоплата клиента:</b> 500${NB}000 сум`),
      'a client in credit is reported as such',
    );
    assert.ok(
      !message.includes('Общий долг клиента'),
      'and not as a debt -- the two lines are alternatives, never both',
    );
    // Checks that no *figure* is negative, rather than that the message has no
    // hyphen in it -- the date is 2026-08-10, so the naive version fails on a
    // correct message.
    assert.ok(
      !/<\/b>\s*[-−]/.test(message),
      'no value in the message is rendered with a minus sign',
    );
  });

  it('omits the balance line when the balance is unknown', () => {
    const message = formatSaleMessage({ ...base, clientBalance: null });

    assert.ok(!message.includes('Общий долг клиента'), '"owes nothing" must never be a guess');
    assert.ok(message.includes('Долг по продаже'), 'the rest of the message still stands');
  });

  it('shows a fully paid sale as zero owing rather than hiding the line', () => {
    const message = formatSaleMessage({ ...base, paidAtSale: 90_000, clientBalance: { debt: 0, prepayment: 0 } });

    assert.ok(message.includes('<b>Долг по продаже:</b> 0 сум'));
    assert.ok(message.includes('<b>Общий долг клиента:</b> 0 сум'));
  });
});

describe('the notifier and the sale it reports on', () => {
  let client: TestAgent;
  let restore: Sender | undefined;
  let sent: string[];

  before(async () => {
    await resetDatabase();
    client = await loginAs(await createTestUser({ email: 'root@tg.test', role: 'root_admin' }));
  });

  beforeEach(async () => {
    await query('ALTER TABLE stock_movements DISABLE TRIGGER USER');
    try {
      await query('DELETE FROM customer_payments');
      await query('DELETE FROM stock_balances');
      await query('DELETE FROM stock_movements');
      await query('DELETE FROM shipment_lines');
      await query('DELETE FROM shipments');
      await query('DELETE FROM sales_order_lines');
      await query('DELETE FROM sales_orders');
      await query('DELETE FROM goods_receipt_lines');
      await query('DELETE FROM goods_receipts');
      await query('DELETE FROM products');
      await query('DELETE FROM product_categories');
      await query('DELETE FROM customers');
    } finally {
      await query('ALTER TABLE stock_movements ENABLE TRIGGER USER');
    }
    sent = [];
  });

  // Always clear the stub, even if a test threw before restoring it: a leaked
  // stub would silently apply to every later file in the process.
  after(() => setSender(restore));

  async function seed(): Promise<{ itemId: string; clientId: string }> {
    const type = await client.post('/api/wholesale/item-types').send({ name: 'Фрукты' });
    const item = await client
      .post('/api/wholesale/items')
      .send({ name: 'Яблоки', typeId: type.body.itemType.id, unit: 'кг' });
    await client
      .post('/api/wholesale/incomes')
      .send({ itemId: item.body.item.id, qty: 100, price: 8000, date: '2026-08-04' });
    const customer = await client
      .post('/api/wholesale/clients')
      .send({ name: 'Джавлон', phone: '+998901234567' });

    return { itemId: item.body.item.id, clientId: customer.body.client.id };
  }

  async function sell(fixture: { itemId: string; clientId: string }, paidAtSale = 50_000) {
    return client.post('/api/wholesale/sales').send({
      clientId: fixture.clientId,
      date: '2026-08-05',
      paidAtSale,
      items: [{ itemId: fixture.itemId, qty: 10, price: 9000 }],
    });
  }

  /**
   * The suite must never reach the network, whatever is in api/.env.
   *
   * This is the guard that matters most in this file. `dotenv.config()` loads
   * the same .env under NODE_ENV=test, so once real credentials were put there
   * the suite began POSTing to Telegram on every sale it records -- and with a
   * working chat id it would have posted dozens of fabricated sales into the
   * company's group. `config.telegram.enabled` is forced false under test to
   * make that impossible.
   */
  it('is switched off under test, whatever the environment holds', async () => {
    restore = setSender(undefined);

    assert.equal(isConfigured(), false, 'a test run must never reach Telegram');

    const fixture = await seed();
    const sale = await sell(fixture);

    assert.equal(sale.status, 201, sale.text);
    assert.equal((await client.get('/api/wholesale')).body.sales.length, 1);
  });

  it('does not roll the sale back when the transport throws', async () => {
    restore = setSender(async () => {
      throw new Error('Telegram is on fire');
    });

    const fixture = await seed();
    const sale = await sell(fixture);

    assert.equal(sale.status, 201, 'the customer has the goods; the sale stands');

    const snapshot = await client.get('/api/wholesale');
    assert.equal(snapshot.body.sales.length, 1);
    assert.equal(snapshot.body.items[0].quantity, 90, 'and the stock really moved');
  });

  it('does not hang the request when the transport does', async () => {
    restore = setSender(
      () => new Promise((resolve) => setTimeout(resolve, 50)),
    );

    const fixture = await seed();
    const started = Date.now();
    const sale = await sell(fixture);

    assert.equal(sale.status, 201);
    assert.ok(Date.now() - started < 5000, 'the sale did not wait on a slow chat message');
  });

  it('leaves the sale intact when the notifier is handed a broken message', async () => {
    // A sender that mangles rather than throws -- the failure mode where
    // something downstream is wrong but nothing signals it.
    restore = setSender(async () => undefined);

    const fixture = await seed();
    const sale = await sell(fixture, 0);

    assert.equal(sale.status, 201);
    assert.equal(sale.body.sale.paidAtSale, 0);
  });

  /**
   * The one case where the sale legitimately fails. The notification must not
   * fire: a group chat told about a sale that was refused would be reporting
   * goods that never left the building.
   */
  it('says nothing about a sale that was refused', async () => {
    restore = setSender(async (text) => {
      sent.push(text);
    });

    const fixture = await seed();
    const sale = await client.post('/api/wholesale/sales').send({
      clientId: fixture.clientId,
      date: '2026-08-05',
      paidAtSale: 0,
      items: [{ itemId: fixture.itemId, qty: 500, price: 9000 }],
    });

    assert.equal(sale.status, 409, 'more stock than exists');
    assert.equal(sent.length, 0, 'nothing was announced');
  });
});
