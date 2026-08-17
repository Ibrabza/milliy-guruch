import type {
  ImportReport,
  ImportRowBase,
  SupplierImportReport,
} from '../../shared/api/types.ts';
import { useStore } from '../../stores/useStore.ts';

/**
 * The six Excel imports, as one list.
 *
 * They share a request, a `dryRun` flag and a report skeleton, so the screens
 * share a dialog; what differs is the endpoint, the columns the file must
 * carry, what the numbers in the report are counting, and which reads go stale
 * afterwards. All four of those live here, one entry per upload, and the dialog
 * knows none of them.
 */

export type ImportKindKey =
  | 'clients'
  | 'sales'
  | 'clientPayments'
  | 'suppliers'
  | 'supplies'
  | 'supplierPayments';

/** The counts of one report, rewritten in the words of its own file. */
export interface ImportSummary {
  counts: { label: string; value: number }[];
  /**
   * Names the file would bring into being, by category.
   *
   * The most useful thing in a preview and the reason it exists: a misspelling
   * in the file becomes a new client or a new item, and this is where somebody
   * notices «Рис Лазир» sitting beside the «Рис Лазер» they already have.
   */
  invented: { label: string; names: string[] }[];
  /** What the file was worth, where it carries money. */
  totalValue?: number;
}

/** One upload's answer: the raw report, and its counts already read. */
export interface ImportRun {
  report: ImportReport;
  summary: ImportSummary;
}

export interface ImportKind {
  key: ImportKindKey;
  /** Names the file, not the endpoint — this is what the picker shows. */
  label: string;
  /** The columns it must contain, in the order the docs list them. */
  columns: string;
  /** What importing it does to the books. Shown before anybody commits. */
  consequence: string;
  /**
   * Runs the upload and reads its counts in one go.
   *
   * The summary is produced here rather than by a second function on this
   * interface because only this closure knows which shape came back — a
   * balances file counts `created`/`updated`, a history counts
   * `salesCreated`/`linesImported`, and the two share no field. Pairing them in
   * one closure keeps each written against its own concrete type, with nothing
   * cast anywhere.
   */
  run: (file: File, dryRun: boolean) => Promise<ImportRun>;
  /** Re-reads whatever this import moved. */
  refresh: () => Promise<void>;
}

/**
 * Which line of the file a report row is about.
 *
 * Read across the shapes rather than given six describers of its own: every
 * report names its party and most name a second thing beside it, under keys
 * that differ only in spelling. A row nobody can place is still worth showing
 * with its number.
 */
export function describeRow(row: ImportRowBase): string {
  const fields = row as unknown as Record<string, unknown>;
  const parts = ['name', 'clientName', 'supplierName', 'itemName', 'detail', 'date']
    .map((key) => fields[key])
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '');

  return parts.length > 0 ? [...new Set(parts)].join(' · ') : '—';
}

/**
 * The kinds this screen offers, bound to the stores that have to be re-read.
 *
 * A hook because the bindings are store methods; the list is rebuilt each
 * render, which costs nothing and keeps the closures current.
 */
export function useImportKinds(keys: readonly ImportKindKey[]): ImportKind[] {
  const { data, suppliers } = useStore();

  // Deliveries and supplier payments move both sides: the supplier's balance is
  // the server's arithmetic, and the snapshot holds the items and receipts the
  // same file created.
  const refreshBoth = async () => {
    await Promise.all([data.reload(), suppliers.load()]);
  };

  const all: Record<ImportKindKey, ImportKind> = {
    clients: {
      key: 'clients',
      label: 'Клиенты и балансы',
      columns: 'Имя · Телефон · Долг · Оплачено · Оборот',
      consequence:
        'Записывает начальный баланс на клиента — продажи и платежи не создаются. ' +
        'Не используйте вместе с импортом продаж за тот же период: оба увеличивают долг.',
      run: async (file, dryRun) => {
        const report = await data.importClients(file, dryRun);
        return {
          report,
          summary: {
            counts: [
              { label: 'Создано клиентов', value: report.created },
              { label: 'Дополнено', value: report.updated },
              { label: 'Пропущено', value: report.skipped },
            ],
            invented: [],
          },
        };
      },
      refresh: () => data.reload(),
    },

    sales: {
      key: 'sales',
      label: 'История продаж',
      columns: 'Дата · Клиент · Товар · Количество · Цена · Сумма',
      consequence:
        'Создаёт продажи и увеличивает долг клиентов. Остатки на складе не меняются — ' +
        'товар ушёл до этой системы. Строки с одним клиентом и одной датой станут одной продажей.',
      run: async (file, dryRun) => {
        const report = await data.importSales(file, dryRun);
        return {
          report,
          summary: {
            counts: [
              { label: 'Продаж', value: report.salesCreated },
              { label: 'Строк', value: report.linesImported },
              { label: 'Пропущено', value: report.skipped },
            ],
            invented: [
              { label: 'Новые клиенты', names: report.clientsCreated },
              { label: 'Новые товары', names: report.itemsCreated },
            ],
            totalValue: report.totalValue,
          },
        };
      },
      refresh: () => data.reload(),
    },

    clientPayments: {
      key: 'clientPayments',
      label: 'Оплаты клиентов',
      columns: 'Дата · Клиент · Сумма',
      consequence:
        'Вторая половина истории: продажи создают долг, эти платежи его гасят. ' +
        'Импорт одних продаж оставит клиентов должными больше, чем на самом деле.',
      run: async (file, dryRun) => {
        const report = await data.importClientPayments(file, dryRun);
        return {
          report,
          summary: {
            counts: [
              { label: 'Платежей', value: report.paymentsCreated },
              { label: 'Принято строк', value: report.imported },
              { label: 'Пропущено', value: report.skipped },
            ],
            invented: [{ label: 'Новые клиенты', names: report.clientsCreated }],
            totalValue: report.totalValue,
          },
        };
      },
      refresh: () => data.reload(),
    },

    suppliers: {
      key: 'suppliers',
      label: 'Поставщики и балансы',
      columns: 'Название · Телефон · Долг · Оплачено · Оборот',
      consequence:
        'Записывает начальный баланс на поставщика. Совпадение ищется по телефону: ' +
        'известный номер дополняет существующего, неизвестный создаёт нового — даже с тем же названием.',
      run: async (file, dryRun) => run(suppliers.importBalances(file, dryRun)),
      refresh: () => suppliers.load(),
    },

    supplies: {
      key: 'supplies',
      label: 'Поставки',
      columns: 'Дата · Поставщик · Товар · Количество · Цена · Сумма',
      consequence:
        'Создаёт поставки и увеличивает долг перед поставщиками. Остатки на складе не меняются, ' +
        'и цена товара не переписывается — историческая закупка не должна менять сегодняшнюю цену. ' +
        'В этом файле поставщик ищется по названию.',
      run: async (file, dryRun) => run(suppliers.importSupplies(file, dryRun)),
      refresh: refreshBoth,
    },

    supplierPayments: {
      key: 'supplierPayments',
      label: 'Оплаты поставщикам',
      columns: 'Дата · Поставщик · Сумма',
      consequence:
        'Создаёт отдельные платежи — ни один не привязан к поставке, потому что файл не говорит, ' +
        'какую именно поставку он закрывает. В общий оплаченный итог они идут как обычные платежи.',
      run: async (file, dryRun) => run(suppliers.importPayments(file, dryRun)),
      refresh: refreshBoth,
    },
  };

  return keys.map((key) => all[key]);
}

/** All three supplier uploads answer alike, so all three read alike. */
async function run(pending: Promise<SupplierImportReport>): Promise<ImportRun> {
  const report = await pending;
  return { report, summary: summariseSupplier(report) };
}

/** All three supplier files answer in one shape, so they read it one way. */
function summariseSupplier(report: SupplierImportReport): ImportSummary {
  return {
    counts: [
      { label: 'Создано поставщиков', value: report.suppliersCreated.length },
      { label: 'Дополнено', value: report.suppliersUpdated },
      { label: 'Документов', value: report.documentsCreated },
      { label: 'Пропущено', value: report.skipped },
    ],
    invented: [
      { label: 'Новые поставщики', names: report.suppliersCreated },
      { label: 'Новые товары', names: report.itemsCreated },
    ],
    totalValue: report.totalValue,
  };
}
