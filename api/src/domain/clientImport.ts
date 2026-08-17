/**
 * Reading a client list out of somebody's spreadsheet.
 *
 * The hard part of an import is not the parsing, it is that the file was
 * written by a person. Columns are in the wrong order, headed in Russian or
 * English or both, money has spaces in it, phone numbers have brackets, and one
 * row in forty is blank. Everything in this module is about accepting that
 * without silently importing nonsense.
 *
 * Pure functions only -- no database, no file handling -- so every rule below
 * can be tested against a literal.
 */

/** The five columns the file is expected to carry. */
export interface ClientImportRow {
  name: string;
  phone: string;
  /** What the old books say the client still owes. */
  loan: number;
  /** What they have already paid. */
  paid: number;
  /** What they have traded in total. */
  tradeTotal: number;
}

export type ImportOutcome = 'created' | 'updated' | 'skipped';

export interface ImportedRowReport {
  /** 1-based row number *in the file*, header included, so it matches Excel. */
  row: number;
  name: string;
  phone: string;
  outcome: ImportOutcome;
  /** Set when the row could not be used at all. */
  error?: string;
  /**
   * Set when the row was used but something about it did not add up -- most
   * often `tradeTotal - paid` disagreeing with the stated `loan`. The row is
   * imported and the discrepancy reported rather than silently resolved.
   */
  warning?: string;
}

export interface ClientImportReport {
  /** True when nothing was written -- a preview run. */
  dryRun: boolean;
  created: number;
  updated: number;
  skipped: number;
  rows: ImportedRowReport[];
}

/* ── headers ──────────────────────────────────────────────────────────── */

/**
 * What each column may be called.
 *
 * Matched case-insensitively against the header row after stripping spaces and
 * punctuation, so "Phone number", "phone_number" and "Телефон №" all land on
 * the same field. Both languages are listed because the file will have been
 * maintained by whoever maintained it, and asking them to rename their columns
 * before the import is how an import does not happen.
 */
const HEADER_ALIASES: Record<keyof ClientImportRow, readonly string[]> = {
  name: ['name', 'имя', 'клиент', 'фио', 'название', 'nomi', 'ism', 'mijoz'],
  phone: ['phone', 'phonenumber', 'телефон', 'номер', 'номертелефона', 'tel', 'telefon'],
  loan: ['loan', 'load', 'долг', 'qarz', 'debt', 'остаток'],
  paid: ['paid', 'оплачено', 'оплата', 'tolangan', 'tolandi'],
  tradeTotal: [
    'totalamountofmoneyoftrade',
    'total',
    'totalamount',
    'сумма',
    'общаясумма',
    'итого',
    'оборот',
    'jami',
    'savdo',
  ],
};

/** Lowercase, strip everything that is not a letter or a digit. */
export function normaliseHeader(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

/**
 * Map each expected field to the column index it was found at.
 *
 * `loan` is the one field allowed to be missing -- it is derivable from the
 * other two, and a file that states only "traded" and "paid" is perfectly
 * usable. Everything else is required, and a file missing one of them is
 * rejected whole rather than imported with a column silently defaulted to zero.
 */
export function mapHeaders(header: readonly unknown[]): {
  columns: Partial<Record<keyof ClientImportRow, number>>;
  missing: string[];
} {
  const normalised = header.map((cell) =>
    cell === null || cell === undefined ? '' : normaliseHeader(String(cell)),
  );

  const columns: Partial<Record<keyof ClientImportRow, number>> = {};

  for (const [field, aliases] of Object.entries(HEADER_ALIASES) as [
    keyof ClientImportRow,
    readonly string[],
  ][]) {
    const index = normalised.findIndex((cell) => cell !== '' && aliases.includes(cell));
    if (index !== -1) columns[field] = index;
  }

  const missing = (['name', 'phone', 'paid', 'tradeTotal'] as const)
    .filter((field) => columns[field] === undefined)
    .map((field) => field);

  return { columns, missing };
}

/* ── values ───────────────────────────────────────────────────────────── */

/**
 * A money cell.
 *
 * Excel usually hands back a real number, in which case this is a no-op. When
 * it is text -- and it often is, because the column was formatted as text or
 * typed with a space as a thousands separator -- the spaces, non-breaking
 * spaces and apostrophes come out, and a comma is read as a decimal point
 * because that is what it means to whoever typed it.
 *
 * Returns null for anything that is not a number after all that, so the caller
 * can report the row rather than importing a zero it invented.
 */
export function parseMoney(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;

  const cleaned = String(value)
    .replace(/[\s '’]/g, '')
    .replace(',', '.')
    // A trailing currency word or symbol is noise, not data.
    .replace(/(сум|so'm|som|uzs|₽|\$)$/iu, '');

  if (cleaned === '') return 0;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * A phone cell, as text.
 *
 * Excel will have turned `998901234567` into a number and possibly into
 * scientific notation, so numbers are rendered without exponent before anything
 * else touches them.
 */
export function parsePhone(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return BigInt(Math.trunc(value)).toString();
  return String(value).trim();
}

/**
 * The key two clients are considered the same by.
 *
 * Digits only, and the Uzbek country code dropped, so `+998 90 123-45-67`,
 * `998901234567` and `901234567` all match. Without that, an import run twice
 * against a file somebody reformatted would double every balance in it.
 */
export function phoneKey(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length > 9 && digits.startsWith('998')) return digits.slice(3);
  return digits;
}

/** Case- and space-insensitive, for matching a client by name. */
export function nameKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Is this row worth looking at?
 *
 * A spreadsheet's used range routinely extends past the data -- someone deleted
 * a row's contents rather than the row. Those arrive as an array of nulls and
 * are not errors; they are simply not rows.
 */
export function isBlankRow(cells: readonly unknown[]): boolean {
  return cells.every(
    (cell) => cell === null || cell === undefined || String(cell).trim() === '',
  );
}

/**
 * Money is compared to the сум rather than exactly.
 *
 * The three columns come from a spreadsheet where the total was probably a
 * formula over rounded figures, so an exact comparison would warn on almost
 * every row and train whoever reads the report to ignore it.
 */
export const RECONCILIATION_TOLERANCE = 1;

/**
 * Check the stated debt against the other two columns.
 *
 * Returns a sentence when they disagree, and nothing when they do not. The row
 * is imported either way -- the file is the customer's record of their own
 * business, and refusing it because the arithmetic is off by a thousand сум
 * would mean the import never runs. Surfacing it is the useful thing.
 */
export function reconcile(row: ClientImportRow, statedLoan: number | undefined): string | undefined {
  if (statedLoan === undefined) return undefined;

  const derived = row.tradeTotal - row.paid;
  if (Math.abs(derived - statedLoan) <= RECONCILIATION_TOLERANCE) return undefined;

  return (
    `Долг в файле (${statedLoan}) не сходится с разницей ` +
    `${row.tradeTotal} − ${row.paid} = ${derived}. Импортировано по сумме и оплате.`
  );
}
