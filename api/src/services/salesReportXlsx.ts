/**
 * The Excel rendering of a client's purchase history.
 *
 * Kept apart from the query that produces the data so that the numbers can be
 * tested without parsing a spreadsheet, and the spreadsheet can be produced
 * from a literal without a database.
 *
 * The document is handed to a customer, so the decisions here are about how it
 * reads on a printed page rather than how it parses: real numeric cells with a
 * thousands format (not pre-formatted strings, which Excel right-aligns as text
 * and refuses to sum), a bold header, and a bold total on the row after the
 * last one -- where anybody who selects the column will see Excel's own sum
 * agree with it.
 */

import writeXlsxFile, { type Row } from 'write-excel-file/node';

import type { SalesReport } from '../domain/salesReport.ts';

/**
 * `#,##0` renders 540000 as `540 000` under a Russian locale and `540,000`
 * under an English one, which is correct in both: the separator is the
 * reader's convention, not ours. Writing the string ourselves would force one
 * of them on everybody and stop the cell being a number.
 */
const MONEY = '#,##0';
/** Quantities keep two decimals -- 2.5 кг is a real quantity. */
const QUANTITY = '#,##0.##';

/**
 * The two bands that are not data: the column headings and the total.
 *
 * Tints rather than saturated fills, because this is printed as often as it is
 * opened and a solid block of colour costs toner and reads as a highlighter
 * mark. Each pairs a pale fill with a dark ink of the same hue, which keeps the
 * text legible in greyscale too -- where all that survives is the contrast.
 *
 * Blue for the headings and green for the total is the convention a bookkeeper
 * already reads: the blue band says "this row names things", the green one says
 * "this is the figure the document exists to state".
 */
const HEADER_FILL = '#DCE6F1';
const HEADER_INK = '#1F4E79';
const TOTAL_FILL = '#DFF0D8';
const TOTAL_INK = '#1E6B3A';

/**
 * Build the sheet.
 *
 * `write-excel-file` takes an array of rows, each an array of cells, so the
 * document is assembled top to bottom exactly as it reads.
 */
export async function salesReportToXlsx(report: SalesReport): Promise<Buffer> {
  const heading = {
    fontWeight: 'bold',
    backgroundColor: HEADER_FILL,
    textColor: HEADER_INK,
  } as const;

  const header: Row = [
    { value: 'Дата', align: 'left', ...heading },
    { value: 'Товар', align: 'left', ...heading },
    { value: 'Ед.', align: 'left', ...heading },
    { value: 'Цена', align: 'right', ...heading },
    { value: 'Количество', align: 'right', ...heading },
    { value: 'Сумма', align: 'right', ...heading },
  ];

  const body: Row[] = report.rows.map((row) => [
    // A string rather than a Date: the value is a calendar date with no time
    // and no zone, and handing Excel a Date makes it a timestamp that shifts by
    // the reader's offset -- the same one-day-early bug the API avoids
    // everywhere else.
    { value: row.date, type: String },
    { value: row.itemName, type: String },
    { value: row.unit, type: String },
    { value: row.price, type: Number, format: MONEY },
    { value: row.qty, type: Number, format: QUANTITY },
    { value: row.total, type: Number, format: MONEY },
  ]);

  /**
   * The total, on the row directly beneath the last line.
   *
   * Written as a literal value rather than a `SUM()` formula. A formula would
   * recalculate if the recipient edited a cell, which sounds helpful and is
   * not: this is a statement of what was sold, and a document whose total
   * changes when somebody clicks in it is no longer evidence of anything.
   */
  const totalBand = {
    fontWeight: 'bold',
    backgroundColor: TOTAL_FILL,
    textColor: TOTAL_INK,
  } as const;

  const totalRow: Row = [
    { value: 'Итого', align: 'left', ...totalBand },
    // Blank spacers. The total belongs under the column it totals, so the four
    // cells between the label and the figure are empty rather than merged --
    // a merged cell is harder for a recipient to copy out of. They still carry
    // the fill, so the band reads as one row instead of two tinted ends with a
    // white gap between them.
    { ...totalBand },
    { ...totalBand },
    { ...totalBand },
    { ...totalBand },
    { value: report.totals.total, type: Number, format: MONEY, align: 'right', ...totalBand },
  ];

  const data = [header, ...body, totalRow];

  return writeXlsxFile(data, {
    columns: [
      { width: 12 },
      { width: 34 },
      { width: 6 },
      { width: 14 },
      { width: 13 },
      { width: 16 },
    ],
    // Freezing the header keeps the column meanings on screen while scrolling a
    // long period, which is the whole reason anybody asks for a range.
    stickyRowsCount: 1,
    sheet: 'Продажи',
  }).toBuffer();
}

/**
 * A filename the recipient can file without renaming: who it is about, then
 * the period it covers -- `Джавлон Ака-2026-08-01_2026-08-31.xlsx`.
 *
 * The client's name is in it and transliteration is not attempted -- Excel and
 * every modern browser handle UTF-8 filenames, and "Джавлон Ака" is what the
 * person receiving it calls the document. Characters a filesystem would reject
 * are replaced rather than stripped, so two clients whose names differ only by
 * punctuation still get different files.
 */
export function salesReportFilename(report: SalesReport): string {
  const safeName = report.client.name.replace(/[\\/:*?"<>|]+/g, '-').trim();
  return `${safeName}-${report.from}_${report.to}.xlsx`;
}
