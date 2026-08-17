/**
 * Reading supplier data out of spreadsheets — three files, one module.
 *
 *   balances  | Name | phone number | loan | paid | total amount of trade |
 *   supplies  | Date | Supplier name | item | amount | price per unit | total |
 *   payments  | Date | Supplier name | amount |
 *
 * They share a shape and most of their rules, so they share a file. The parsing
 * primitives -- money, phones, names, dates -- come from clientImport.ts and
 * salesImport.ts rather than being restated: a phone written `+998 90 …` must
 * mean the same thing on every screen in this system, and the only way to
 * guarantee that is one implementation.
 *
 * Pure functions only.
 */

import { normaliseHeader } from './clientImport.ts';

/* ── the three row shapes ─────────────────────────────────────────────── */

export interface SupplierBalanceRow {
  name: string;
  phone: string;
  paid: number;
  tradeTotal: number;
}

export interface SupplyRow {
  date: string;
  supplierName: string;
  itemName: string;
  qty: number;
  price: number;
  statedTotal: number | undefined;
}

export interface SupplierPaymentRow {
  date: string;
  supplierName: string;
  amount: number;
}

/* ── the shared report shape ──────────────────────────────────────────── */

export type SupplierImportOutcome = 'created' | 'updated' | 'imported' | 'skipped';

export interface SupplierImportRowReport {
  /** 1-based row number in the file, header included, so it matches Excel. */
  row: number;
  supplierName: string;
  /** Filled in by whichever import produced it; blank where it has no meaning. */
  detail: string;
  outcome: SupplierImportOutcome;
  error?: string;
  warning?: string;
}

export interface SupplierImportReport {
  dryRun: boolean;
  /** Suppliers this file created. */
  suppliersCreated: string[];
  /** Existing suppliers this file added to. */
  suppliersUpdated: number;
  /** Rows accepted -- receipts, payments or balance lines depending on the file. */
  imported: number;
  skipped: number;
  /** Documents written: receipts for a supply file, payments for a payment file. */
  documentsCreated: number;
  /** Items invented by a supply import. Empty for the other two. */
  itemsCreated: string[];
  /** Total value the file carried, added to what suppliers are owed or paid. */
  totalValue: number;
  rows: SupplierImportRowReport[];
}

/* ── headers ──────────────────────────────────────────────────────────── */

const SUPPLIER_NAME = [
  'name',
  'suppliername',
  'namesupplier',
  'supplier',
  'имя',
  'поставщик',
  'названиепоставщика',
  'название',
  'nomi',
  'taminotchi',
];

const BALANCE_ALIASES = {
  name: SUPPLIER_NAME,
  phone: ['phone', 'phonenumber', 'телефон', 'номер', 'номертелефона', 'tel', 'telefon'],
  loan: ['loan', 'loanofuser', 'load', 'долг', 'qarz', 'debt', 'остаток'],
  paid: ['paid', 'оплачено', 'оплата', 'tolangan', 'tolandi'],
  tradeTotal: [
    'totalamountoftrade',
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
} as const satisfies Record<string, readonly string[]>;

const SUPPLY_ALIASES = {
  date: ['date', 'дата', 'sana'],
  supplierName: SUPPLIER_NAME,
  itemName: ['item', 'товар', 'наименование', 'продукт', 'mahsulot', 'tovar'],
  qty: ['amount', 'количество', 'колво', 'кол', 'qty', 'quantity', 'miqdor', 'soni'],
  price: ['priceperunit', 'price', 'цена', 'ценазаединицу', 'narx', 'birliknarxi'],
  total: ['totalprice', 'total', 'сумма', 'итого', 'общаясумма', 'jami'],
} as const satisfies Record<string, readonly string[]>;

const PAYMENT_ALIASES = {
  date: ['date', 'дата', 'sana'],
  supplierName: SUPPLIER_NAME,
  amount: ['amount', 'сумма', 'оплата', 'оплачено', 'summa', 'tolov', 'miqdor'],
} as const satisfies Record<string, readonly string[]>;

/**
 * Match a header row against a set of aliases.
 *
 * One function for all three files. `required` is passed in rather than derived
 * because each file has a different optional column -- the balance file can
 * omit `loan`, the supply file can omit `total`, and the payment file has
 * nothing optional at all.
 */
function match<T extends Record<string, readonly string[]>>(
  header: readonly unknown[],
  aliases: T,
  required: readonly (keyof T)[],
): { columns: Partial<Record<keyof T, number>>; missing: (keyof T)[] } {
  const normalised = header.map((cell) =>
    cell === null || cell === undefined ? '' : normaliseHeader(String(cell)),
  );

  const columns: Partial<Record<keyof T, number>> = {};

  for (const [field, names] of Object.entries(aliases) as [keyof T, readonly string[]][]) {
    const index = normalised.findIndex((cell) => cell !== '' && names.includes(cell));
    if (index !== -1) columns[field] = index;
  }

  return { columns, missing: required.filter((field) => columns[field] === undefined) };
}

export function mapBalanceHeaders(header: readonly unknown[]) {
  return match(header, BALANCE_ALIASES, ['name', 'phone', 'paid', 'tradeTotal']);
}

export function mapSupplyHeaders(header: readonly unknown[]) {
  return match(header, SUPPLY_ALIASES, ['date', 'supplierName', 'itemName', 'qty', 'price']);
}

export function mapPaymentHeaders(header: readonly unknown[]) {
  return match(header, PAYMENT_ALIASES, ['date', 'supplierName', 'amount']);
}

/* ── matching ─────────────────────────────────────────────────────────── */

/**
 * How a row is matched to a supplier that already exists.
 *
 * **The phone is the identity.** A row whose phone matches an existing supplier
 * is added to that supplier *even when the name differs* -- the same business
 * under a slightly different spelling, which is the ordinary case in a file
 * maintained by hand. A row whose phone matches nothing is a new supplier, even
 * if the name is one already on file.
 *
 * That is the opposite priority to a name-first rule, and it is deliberate: two
 * suppliers can share a name, and one supplier is routinely written three ways,
 * so the name is the unreliable field. The phone is the one somebody dials.
 *
 * A row with no phone at all has nothing better to go on and falls back to the
 * name. That is the only case where a name can match.
 */
export type SupplierMatch =
  | { kind: 'phone'; id: string }
  | { kind: 'name'; id: string }
  | { kind: 'none' };

export function matchSupplier(
  phoneKeyed: string,
  namedKeyed: string,
  byPhone: ReadonlyMap<string, string>,
  byName: ReadonlyMap<string, string>,
): SupplierMatch {
  if (phoneKeyed !== '') {
    const id = byPhone.get(phoneKeyed);
    // A phone that is present and unknown means a new supplier, full stop. It
    // must NOT fall through to the name, or "same name, different phone" would
    // merge two genuinely different businesses.
    return id === undefined ? { kind: 'none' } : { kind: 'phone', id };
  }

  const id = byName.get(namedKeyed);
  return id === undefined ? { kind: 'none' } : { kind: 'name', id };
}

/**
 * Said when a phone matched but the name did not.
 *
 * Not an error -- this is the case the rules are built to handle -- but the one
 * a person most wants to see, because it is also what a mistyped phone number
 * looks like.
 */
export function renameNotice(existingName: string, fileName: string): string | undefined {
  if (existingName.trim().toLowerCase() === fileName.trim().toLowerCase()) return undefined;
  return `Телефон совпал с поставщиком «${existingName}», имя в файле — «${fileName}». Данные добавлены к существующему.`;
}
