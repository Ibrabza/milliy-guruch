/**
 * A client's purchase history over a date range, and the Excel document it
 * becomes.
 *
 * The query is here; the shape is in src/domain/salesReport.ts and the
 * rendering is in ./salesReportXlsx.ts. Splitting them keeps the arithmetic
 * testable without a spreadsheet parser and the spreadsheet testable without a
 * database.
 */

import { query } from '../db/pool.ts';
import { toDisplayUnit, toIsoDate, toNumber } from '../domain/wholesale.ts';
import { totalsOf, type SalesReport, type SalesReportRow } from '../domain/salesReport.ts';
import { notFound } from '../errors.ts';
import type { SalesReportQuery } from '../schemas/salesReport.ts';

/**
 * Every line the client bought between two dates, oldest first.
 *
 * Ordered ascending, unlike the ledger lists elsewhere in this API: a statement
 * handed to a customer reads as a story from the start of the period, and a
 * running total down the page only makes sense in that direction.
 *
 * `status <> 'cancelled'` excludes sales a root user deleted. That is the same
 * filter listSales applies, and it has to be: a client's statement must agree
 * with the client's screen, and charging for a sale the system says never
 * happened is the one error in a document like this that is worse than a
 * missing row.
 */
export async function salesReport(
  clientId: string,
  params: SalesReportQuery,
): Promise<SalesReport> {
  const client = await query<{ id: string; name: string; phone: string | null }>(
    `SELECT id, name, phone FROM customers WHERE id = $1 AND deleted_at IS NULL`,
    [clientId],
  );

  const found = client.rows[0];
  if (found === undefined) throw notFound('Клиент не найден');

  const { rows } = await query<{
    order_date: Date;
    sale_id: string;
    product_id: string;
    item_name: string;
    unit_of_measure: string;
    unit_price: string;
    quantity: string;
    line_total: string;
  }>(
    // Inclusive on both ends -- see the note on the schema. `order_date` is a
    // `date`, so no timezone arithmetic is involved and the bounds mean what a
    // person picking two days in a form means by them.
    `SELECT o.order_date,
            o.id AS sale_id,
            l.product_id,
            p.name AS item_name,
            p.unit_of_measure,
            l.unit_price,
            l.quantity,
            l.line_total
       FROM sales_orders o
       JOIN sales_order_lines l ON l.sales_order_id = o.id
       JOIN products p          ON p.id = l.product_id
      WHERE o.customer_id = $1
        AND o.status <> 'cancelled'
        AND o.order_date >= $2::date
        AND o.order_date <= $3::date
      ORDER BY o.order_date ASC, o.id ASC, l.line_number ASC`,
    [clientId, params.from, params.to],
  );

  const reportRows: SalesReportRow[] = rows.map((row) => ({
    date: toIsoDate(row.order_date),
    saleId: row.sale_id,
    itemId: row.product_id,
    itemName: row.item_name,
    unit: toDisplayUnit(row.unit_of_measure),
    price: toNumber(row.unit_price),
    qty: toNumber(row.quantity),
    // Taken from the generated column rather than multiplied here. It is what
    // the database stores, what every other total in the system is built from,
    // and it already accounts for the line discount that `price × qty` does not.
    total: toNumber(row.line_total),
  }));

  return {
    client: { id: found.id, name: found.name, phone: found.phone ?? '' },
    from: params.from,
    to: params.to,
    rows: reportRows,
    totals: totalsOf(reportRows),
  };
}
