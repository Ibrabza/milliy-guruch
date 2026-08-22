import type { Client, Item, Payment, Sale, SaleLine } from '../api/types.ts';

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
  /**
   * What is still owed. Floored at zero — an overpayment is not a negative
   * debt, it is `prepayment` below.
   */
  loan: number;
  /**
   * Money the business is holding: what they have paid over and above
   * everything they have bought.
   *
   * A separate field rather than a sign on `loan`, because «Долг: −500 000» is
   * not a sentence anybody says and reads as a bug — while flooring the excess
   * away makes the client's 500 000 vanish from every screen. **Never non-zero
   * at the same time as `loan`.**
   */
  prepayment: number;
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
 * A client's history from before this system, as an Excel import recorded it.
 *
 * The two fields a `Client` carries, narrowed to what the arithmetic needs, so
 * this module does not have to know what else a client is.
 */
export type ClientOpening = Pick<Client, 'openingTradeTotal' | 'openingPaid'>;

/** Anybody entered at the counter. Also the default, so nothing else changes. */
const NO_OPENING: ClientOpening = { openingTradeTotal: 0, openingPaid: 0 };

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
export function allocateClientPayments(
  sales: Sale[],
  payments: Payment[],
  /**
   * What the client already traded and paid before this system knew them,
   * from an Excel import. Optional so a caller with no client to hand — a
   * test, or a screen working from a bare list of sales — reads the same as
   * before.
   */
  opening: ClientOpening = NO_OPENING,
): ClientLedger {
  const oldestFirst = [...sales].sort(compareOldestFirst);

  // The opening figures seed the aggregate rather than joining the allocation
  // below. They are a summary of trade whose individual sales do not exist
  // here, so there is nothing for a payment to be allocated *to* — and the two
  // move together, so the debt they carry (`total − paid`) is already right.
  const totalSold =
    opening.openingTradeTotal + oldestFirst.reduce((sum, sale) => sum + saleTotal(sale), 0);
  const paidAtTill = oldestFirst.reduce((sum, sale) => sum + sale.paidAtSale, 0);
  const standalone = payments.reduce((sum, payment) => sum + payment.amount, 0);
  const paid = opening.openingPaid + paidAtTill + standalone;

  const perSale = new Map<Sale['id'], SaleSettlement>();
  const settled = new Map<Sale['id'], number>();

  let pool = paid;

  // Pass 0: the imported history keeps what was already paid against it, capped
  // at what it is worth — the same ring-fencing pass 1 does for a sale's till
  // payment, and for the same reason: that money settled *that* trade.
  //
  // The opening trade takes part in the allocation rather than sitting beside
  // it, so the per-sale remainders keep summing to `loan`. Leaving it out would
  // let a payment meant for an old debt clear a recent sale on screen while the
  // balance above still showed the money owing.
  const openingSettled = Math.min(
    opening.openingPaid,
    opening.openingTradeTotal,
    Math.max(pool, 0),
  );
  pool -= openingSettled;

  // Pass 1: every sale keeps its own till payment, never more than it is worth.
  // Capping matters — an over-tender must not eat another sale's share.
  for (const sale of oldestFirst) {
    const own = Math.min(sale.paidAtSale, saleTotal(sale), Math.max(pool, 0));
    settled.set(sale.id, own);
    pool -= own;
  }

  // Pass 2: what is left pays down the oldest debt still outstanding — and
  // nothing here is older than the history the client arrived with.
  // Only the pool is decremented: what the opening debt absorbs is not shown
  // per-document anywhere — there are no documents — so the figure is spent
  // rather than recorded. Everything left over is what the sales can claim.
  const openingOutstanding = opening.openingTradeTotal - openingSettled;
  if (pool > 0 && openingOutstanding > 0) {
    pool -= Math.min(openingOutstanding, pool);
  }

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

  // Rounded before the comparison: money here is whole сум, but a client who
  // is exactly square can land a hair either side of zero once an opening
  // balance off a `numeric(18,2)` column has been added in — and a phantom
  // prepayment of 0 would put a credit line on their page for a rounding error.
  const net = Math.round(totalSold - paid);

  return {
    balance: {
      totalSold,
      paid,
      loan: Math.max(net, 0),
      prepayment: Math.max(-net, 0),
    },
    perSale,
  };
}

/** The aggregate alone, for callers with no interest in the per-sale split. */
export function clientBalance(
  sales: Sale[],
  payments: Payment[],
  opening: ClientOpening = NO_OPENING,
): ClientBalance {
  return allocateClientPayments(sales, payments, opening).balance;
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
