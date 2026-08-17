/**
 * Reading a sales history out of somebody's spreadsheet.
 *
 * The sibling of src/domain/clientImport.ts, and it shares that module's
 * money/phone/name helpers rather than restating them. What is here is what a
 * sales file has and a client file does not: a date column, an item column, and
 * the question of which rows belong to the same sale.
 *
 * Pure functions only.
 */

import { normaliseHeader, parseMoney } from './clientImport.ts';

/** One line of the file: one item on one sale. */
export interface SalesImportRow {
  /** ISO calendar date, `YYYY-MM-DD`. */
  date: string;
  clientName: string;
  itemName: string;
  qty: number;
  price: number;
  /** What the file says the line came to. Checked, not trusted. */
  statedTotal: number | undefined;
}

export type SalesImportOutcome = 'imported' | 'skipped';

export interface SalesImportRowReport {
  /** 1-based row number in the file, header included, so it matches Excel. */
  row: number;
  date: string;
  clientName: string;
  itemName: string;
  outcome: SalesImportOutcome;
  error?: string;
  warning?: string;
}

export interface SalesImportReport {
  dryRun: boolean;
  /** Sales created. Rows sharing a date and a client become one sale. */
  salesCreated: number;
  /** Lines imported across those sales. */
  linesImported: number;
  skipped: number;
  /** Clients that did not exist and were created by this import. */
  clientsCreated: string[];
  /** Items that did not exist and were created by this import. */
  itemsCreated: string[];
  /** Total value of everything imported -- what was added to clients' debt. */
  totalValue: number;
  rows: SalesImportRowReport[];
}

/* ── headers ──────────────────────────────────────────────────────────── */

const HEADER_ALIASES = {
  date: ['date', 'дата', 'sana'],
  clientName: ['clientname', 'client', 'имя', 'клиент', 'фио', 'mijoz', 'name'],
  itemName: ['item', 'товар', 'наименование', 'продукт', 'mahsulot', 'tovar'],
  qty: ['amount', 'количество', 'колво', 'кол', 'qty', 'quantity', 'miqdor', 'soni'],
  price: [
    'priceperunit',
    'price',
    'цена',
    'ценазаединицу',
    'цена1',
    'narx',
    'birliknarxi',
  ],
  total: ['totalprice', 'total', 'сумма', 'итого', 'общаясумма', 'jami'],
} as const satisfies Record<string, readonly string[]>;

type Field = keyof typeof HEADER_ALIASES;

/**
 * Map each field to its column index.
 *
 * `total` is optional -- it is `qty × price`, so a file without it is complete.
 * Everything else is required, and a file missing one is rejected whole rather
 * than imported with a column silently defaulted.
 *
 * Note the ordering hazard this avoids: `amount` means quantity in this file
 * and would be a plausible alias for a money column in another. It is listed
 * only under `qty`, and `total` is matched on `totalprice`/`сумма`, so the two
 * cannot collide.
 */
export function mapSalesHeaders(header: readonly unknown[]): {
  columns: Partial<Record<Field, number>>;
  missing: Field[];
} {
  const normalised = header.map((cell) =>
    cell === null || cell === undefined ? '' : normaliseHeader(String(cell)),
  );

  const columns: Partial<Record<Field, number>> = {};

  for (const [field, aliases] of Object.entries(HEADER_ALIASES) as [
    Field,
    readonly string[],
  ][]) {
    const index = normalised.findIndex((cell) => cell !== '' && aliases.includes(cell));
    if (index !== -1) columns[field] = index;
  }

  const missing = (['date', 'clientName', 'itemName', 'qty', 'price'] as const).filter(
    (field) => columns[field] === undefined,
  );

  return { columns, missing: [...missing] };
}

/**
 * The payment file: | Date | Client name | amount |
 *
 * Its own alias set rather than a subset of the sales one, because `amount`
 * means two different things across the two files -- a quantity on a sales row,
 * a sum of money here. Sharing the map would make that collision invisible.
 */
const PAYMENT_ALIASES = {
  date: ['date', 'дата', 'sana'],
  clientName: ['clientname', 'client', 'name', 'имя', 'клиент', 'фио', 'mijoz'],
  amount: ['amount', 'сумма', 'оплата', 'оплачено', 'summa', 'tolov', 'miqdor'],
} as const satisfies Record<string, readonly string[]>;

type PaymentField = keyof typeof PAYMENT_ALIASES;

export function mapClientPaymentHeaders(header: readonly unknown[]): {
  columns: Partial<Record<PaymentField, number>>;
  missing: PaymentField[];
} {
  const normalised = header.map((cell) =>
    cell === null || cell === undefined ? '' : normaliseHeader(String(cell)),
  );

  const columns: Partial<Record<PaymentField, number>> = {};

  for (const [field, aliases] of Object.entries(PAYMENT_ALIASES) as [
    PaymentField,
    readonly string[],
  ][]) {
    const index = normalised.findIndex((cell) => cell !== '' && aliases.includes(cell));
    if (index !== -1) columns[field] = index;
  }

  const missing = (['date', 'clientName', 'amount'] as const).filter(
    (field) => columns[field] === undefined,
  );

  return { columns, missing: [...missing] };
}

/** What a client payment import reports back. */
export interface ClientPaymentImportReport {
  dryRun: boolean;
  /** Payment rows written. */
  paymentsCreated: number;
  imported: number;
  skipped: number;
  /** Clients that did not exist and were created. */
  clientsCreated: string[];
  /** Total paid across the file -- what came off clients' debt. */
  totalValue: number;
  rows: {
    row: number;
    date: string;
    clientName: string;
    amount: number;
    outcome: 'imported' | 'skipped';
    error?: string;
  }[];
}

/* ── dates ────────────────────────────────────────────────────────────── */

/**
 * A date cell, in whatever form it survived Excel in.
 *
 * Three shapes turn up in practice and all three are handled:
 *
 *   - a real Date, when the cell was formatted as a date. Read with the *local*
 *     getters, not toISOString: the library hands back local midnight, and in
 *     any timezone ahead of UTC that instant is still the previous day in UTC.
 *     The naive version reports every sale one day early east of Greenwich --
 *     the same bug src/domain/wholesale.ts documents.
 *   - `2026-08-15`, when somebody typed an ISO date into a text cell.
 *   - `15.08.2026` or `15/08/2026`, which is what a person in this region
 *     actually types. Day first: `03.04.2026` is the third of April, and
 *     guessing American order here would silently shift a third of the year.
 *
 * Returns null for anything else rather than a date it invented.
 */
export function parseImportDate(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${value.getFullYear()}-${month}-${day}`;
  }

  const text = String(value).trim();

  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (iso) return isRealDate(+iso[1]!, +iso[2]!, +iso[3]!) ? text : null;

  const dmy = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(text);
  if (dmy) {
    const [day, month, year] = [+dmy[1]!, +dmy[2]!, +dmy[3]!];
    if (!isRealDate(year, month, day)) return null;
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  return null;
}

/** Rejects the 31st of February, which every naive parser happily accepts. */
function isRealDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const probe = new Date(year, month - 1, day);
  return probe.getFullYear() === year && probe.getMonth() === month - 1 && probe.getDate() === day;
}

/* ── values ───────────────────────────────────────────────────────────── */

/**
 * A quantity. Shares the money parser -- the same spaces, apostrophes and
 * decimal commas turn up in a quantity column -- but must be strictly positive,
 * because a sale of nothing is not a sale and the database refuses it anyway.
 */
export function parseQuantity(value: unknown): number | null {
  const parsed = parseMoney(value);
  if (parsed === null) return null;
  return parsed > 0 ? parsed : null;
}

/** Case- and space-insensitive, for matching an item by name. */
export function itemKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Rows sharing a client and a date are one sale. */
export function saleKey(clientId: string, date: string): string {
  return `${clientId}|${date}`;
}

/**
 * Money is compared to the сум -- see the equivalent note in clientImport.ts.
 */
export const TOTAL_TOLERANCE = 1;

/**
 * Check the stated line total against quantity × price.
 *
 * The computed figure wins, because it is what the database stores and what
 * every other total in the system is derived from. A disagreement is reported
 * and the row imported: the file is the customer's own record of their trade,
 * and refusing it over a rounding difference means the import never runs.
 */
export function checkLineTotal(row: SalesImportRow): string | undefined {
  if (row.statedTotal === undefined) return undefined;

  const computed = row.qty * row.price;
  if (Math.abs(computed - row.statedTotal) <= TOTAL_TOLERANCE) return undefined;

  return (
    `Сумма в файле (${row.statedTotal}) не сходится с ${row.qty} × ${row.price} = ` +
    `${computed}. Импортировано по количеству и цене.`
  );
}
