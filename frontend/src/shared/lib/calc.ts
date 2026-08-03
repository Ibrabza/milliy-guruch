import type { Item, Payment, Sale, SaleLine } from '../api/types.ts';

/**
 * The derived figures of the domain, in one place.
 *
 * None of these are stored: an item's total value, a sale's total and a
 * client's balance are all recomputed from the underlying records every time
 * they are shown, which is the only way to guarantee they agree with each other.
 */

/** Total value of the stock held for one item. */
export function itemTotalValue(item: Item): number {
  return item.price * item.quantity;
}

/** An item is "заканчивается" once stock has fallen to the threshold. */
export function isLowStock(item: Item): boolean {
  return item.quantity <= item.minQty;
}

export function lineTotal(line: SaleLine): number {
  return line.qty * line.price;
}

export function saleTotal(sale: Sale): number {
  return sale.items.reduce((sum, line) => sum + lineTotal(line), 0);
}

/**
 * What this sale left unpaid *at the till*, on the day it happened.
 *
 * A fact about that moment, not the current state of the debt: a payment the
 * client brings in later is not attached to any one sale, so it does not appear
 * here. For "how much of this sale is still owed today" use
 * `allocateClientPayments` below — reading this figure as the live remainder is
 * what made the sales history contradict the balance above it.
 */
export function unpaidAtSale(sale: Sale): number {
  return Math.max(saleTotal(sale) - sale.paidAtSale, 0);
}

export interface ClientBalance {
  /** Everything the client has ever been billed, across every sale. */
  totalSold: number;
  /** Paid at the till plus every standalone payment since. */
  paid: number;
  /** What is still owed. Floored at zero — an overpayment is not a negative debt. */
  loan: number;
}

/** How one sale stands once the client's payments have been spread across them. */
export interface SaleSettlement {
  /** Settled against this sale: its till payment plus its share of the rest. */
  paid: number;
  /** Still owed on this sale. These sum to the client's `loan`. */
  remaining: number;
}

export interface ClientLedger {
  balance: ClientBalance;
  /** Keyed by sale id. Every sale passed in gets an entry. */
  perSale: Map<Sale['id'], SaleSettlement>;
}

/**
 * Spread a client's payments across their sales, oldest first.
 *
 * ## Why an allocation is needed at all
 *
 * The client runs a tab. Sales bill it; payments — whether handed over at the
 * till or brought in weeks later — pay it down. The aggregate is easy
 * arithmetic, but the sales *history* has to show a per-sale outstanding
 * figure, and the obvious `saleTotal - paidAtSale` is wrong: it only ever
 * subtracts what was paid at that one till. A client who later settles their
 * whole balance still shows every past sale as unpaid, for ever, while the
 * balance at the top of the same page reads zero.
 *
 * Allocating makes the two agree by construction — the per-sale remainders are
 * a partition of the debt, so they necessarily sum to `loan`.
 *
 * ## The order
 *
 * Each sale first keeps what was handed over at its own till, capped at what
 * the sale is worth: a client who pays half of today's delivery has settled
 * half of *today's* delivery, not half of one from March. Whatever is left over
 * then pays down the oldest sale still outstanding, which is what money against
 * a running tab does everywhere, and the only defensible default when the payer
 * has not said which sale they are settling.
 *
 * Pass the client's own sales and their standalone payments; the till payments
 * are already carried on the sales as `paidAtSale`.
 */
export function allocateClientPayments(sales: Sale[], payments: Payment[]): ClientLedger {
  const oldestFirst = [...sales].sort(compareOldestFirst);

  const totalSold = oldestFirst.reduce((sum, sale) => sum + saleTotal(sale), 0);
  const paidAtTill = oldestFirst.reduce((sum, sale) => sum + sale.paidAtSale, 0);
  const standalone = payments.reduce((sum, payment) => sum + payment.amount, 0);
  const paid = paidAtTill + standalone;

  const perSale = new Map<Sale['id'], SaleSettlement>();
  const settled = new Map<Sale['id'], number>();

  // Pass 1: every sale keeps its own till payment, never more than it is worth.
  // Capping matters — an over-tender must not eat another sale's share.
  let pool = paid;
  for (const sale of oldestFirst) {
    const own = Math.min(sale.paidAtSale, saleTotal(sale), Math.max(pool, 0));
    settled.set(sale.id, own);
    pool -= own;
  }

  // Pass 2: what is left pays down the oldest sale still outstanding.
  for (const sale of oldestFirst) {
    if (pool <= 0) break;
    const outstanding = saleTotal(sale) - (settled.get(sale.id) ?? 0);
    if (outstanding <= 0) continue;

    const applied = Math.min(outstanding, pool);
    settled.set(sale.id, (settled.get(sale.id) ?? 0) + applied);
    pool -= applied;
  }

  for (const sale of oldestFirst) {
    const salePaid = settled.get(sale.id) ?? 0;
    perSale.set(sale.id, {
      paid: salePaid,
      remaining: Math.max(saleTotal(sale) - salePaid, 0),
    });
  }

  return { balance: { totalSold, paid, loan: Math.max(totalSold - paid, 0) }, perSale };
}

/** The aggregate alone, for callers with no interest in the per-sale split. */
export function clientBalance(sales: Sale[], payments: Payment[]): ClientBalance {
  return allocateClientPayments(sales, payments).balance;
}

/**
 * Oldest first, with the id as a tiebreaker so two sales on the same day have a
 * stable order. Ids are numeric strings from a bigint column, so they are
 * compared as numbers — '10' sorts before '9' as text, which would allocate to
 * the wrong sale for any client with more than nine of them.
 */
function compareOldestFirst(a: Sale, b: Sale): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  return Number(a.id) - Number(b.id);
}
