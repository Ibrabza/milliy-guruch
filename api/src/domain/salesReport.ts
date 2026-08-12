/**
 * A client's purchase history over a date range: the shape of the document,
 * separate from the query that fills it and the writer that renders it.
 *
 * One row per *line* of a sale rather than one per sale. A client asking "what
 * did I buy in August" wants to see the rice and the sacks separately, priced;
 * a row that said only "Sale #47 — 540 000" is a figure they cannot check
 * against anything they remember.
 */

export interface SalesReportRow {
  /** ISO calendar date of the sale, `YYYY-MM-DD`. */
  date: string;
  saleId: string;
  itemId: string;
  itemName: string;
  /** The display unit — кг, шт — so `10` is not ambiguous on a printed page. */
  unit: string;
  /** Price per unit, as charged on this line. */
  price: number;
  /** How many units. `amount` in the customer's language. */
  qty: number;
  /** price × qty, as the document states it. */
  total: number;
}

export interface SalesReportTotals {
  /** The sum of the `total` column -- the figure at the foot of the table. */
  total: number;
  /** How many lines it is made of. */
  rows: number;
}

export interface SalesReport {
  client: { id: string; name: string; phone: string };
  /** Inclusive bounds, exactly as requested. */
  from: string;
  to: string;
  rows: SalesReportRow[];
  totals: SalesReportTotals;
}

/**
 * The total at the foot of the table.
 *
 * Summed from the rows the document actually contains rather than by a separate
 * aggregate over the same filters. Those are two chances to disagree, and the
 * one that matters is the one the reader can check by adding up the column in
 * front of them -- so it is computed from exactly that column.
 */
export function totalsOf(rows: readonly SalesReportRow[]): SalesReportTotals {
  return {
    total: rows.reduce((sum, row) => sum + row.total, 0),
    rows: rows.length,
  };
}
