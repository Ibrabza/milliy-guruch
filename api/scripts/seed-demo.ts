/**
 * Demo data: ~18 months of believable trading, so every chart on /stats and
 * every screen has something to draw.
 *
 *   TELEGRAM_BOT_TOKEN= TELEGRAM_CHAT_ID= node scripts/seed-demo.ts
 *
 * Everything goes through the real services, so stock, balances and the change
 * log stay consistent exactly as if a person had typed it all in. Deterministic
 * (seeded RNG): running it twice produces the same story twice — don't.
 *
 * Telegram is silenced twice over: the env vars above blank the credentials,
 * and a no-op sender is installed before the first sale.
 */
import { pool } from '../src/db/pool.ts';
import * as expenses from '../src/services/expenseService.ts';
import * as staffService from '../src/services/staffService.ts';
import { setSender } from '../src/services/telegram.ts';
import * as ws from '../src/services/wholesaleService.ts';

setSender(async () => {});

const START = '2025-06-02';
const END = new Date().toISOString().slice(0, 10);
const ROOT_USER = '1';
const ACCOUNTANT_USER = '7';

/* ── deterministic randomness ─────────────────────────────────────────── */

let seed = 20261214;
function rand(): number {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
}
const between = (min: number, max: number) => min + rand() * (max - min);
const int = (min: number, max: number) => Math.floor(between(min, max + 1));
const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)]!;
const chance = (p: number) => rand() < p;
const roundTo = (value: number, step: number) => Math.max(step, Math.round(value / step) * step);

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
/** 0 at START, 1 at END: business grows over the period. */
const progress = (iso: string) =>
  (Date.parse(iso) - Date.parse(START)) / (Date.parse(END) - Date.parse(START));
/** Autumn harvest peak, summer lull. */
const season = (iso: string) => 1 + 0.35 * Math.cos(((Number(iso.slice(5, 7)) - 10) / 12) * 2 * Math.PI);
/** Who typed it: mostly the accountant, the owner now and then. */
const actor = () => (chance(0.7) ? ACCOUNTANT_USER : ROOT_USER);

/* ── catalogue ────────────────────────────────────────────────────────── */

interface Product {
  id: string;
  typeId: string;
  unit: string;
  cost: number;
  markup: number;
  /** Typical line size. */
  lot: [number, number];
  /** Stock to top up to on delivery day. */
  target: number;
  stock: number;
  supplierId: string;
}

const NEW_TYPES = ['Мука', 'Сахар', 'Крупы', 'Бобовые', 'Специи'];

const NEW_ITEMS: { name: string; type: string; unit: 'кг' | 'л' | 'шт'; cost: number; lot: [number, number] }[] = [
  { name: 'Рис Девзира', type: 'Рис', unit: 'кг', cost: 21000, lot: [50, 400] },
  { name: 'Рис Лазер', type: 'Рис', unit: 'кг', cost: 14500, lot: [100, 600] },
  { name: 'Рис Аланга', type: 'Рис', unit: 'кг', cost: 16500, lot: [50, 300] },
  { name: 'Рис Басмати (Индия)', type: 'Импорт', unit: 'кг', cost: 32000, lot: [25, 150] },
  { name: 'Масло хлопковое', type: 'Масло', unit: 'л', cost: 19000, lot: [20, 200] },
  { name: 'Масло подсолнечное', type: 'Масло', unit: 'л', cost: 17500, lot: [20, 240] },
  { name: 'Мука высший сорт', type: 'Мука', unit: 'кг', cost: 5200, lot: [100, 1000] },
  { name: 'Мука первый сорт', type: 'Мука', unit: 'кг', cost: 4600, lot: [100, 800] },
  { name: 'Сахар-песок', type: 'Сахар', unit: 'кг', cost: 11800, lot: [50, 500] },
  { name: 'Сахар-рафинад', type: 'Сахар', unit: 'шт', cost: 14000, lot: [10, 80] },
  { name: 'Гречка', type: 'Крупы', unit: 'кг', cost: 15500, lot: [25, 200] },
  { name: 'Перловка', type: 'Крупы', unit: 'кг', cost: 7800, lot: [25, 150] },
  { name: 'Нут', type: 'Бобовые', unit: 'кг', cost: 16000, lot: [25, 200] },
  { name: 'Маш', type: 'Бобовые', unit: 'кг', cost: 18500, lot: [25, 150] },
  { name: 'Зира', type: 'Специи', unit: 'кг', cost: 95000, lot: [2, 20] },
];

const SUPPLIERS = [
  { name: 'ООО «Хорезм Агро»', phone: '+998 91 420 11 22', types: ['Рис'] },
  { name: 'ИП Турсунов', phone: '+998 93 305 44 10', types: ['Рис', 'Крупы', 'Бобовые'] },
  { name: 'Agro Import Trade', phone: '+998 90 177 08 09', types: ['Импорт', 'Специи'] },
  { name: 'Ёғ-Мой Савдо', phone: '+998 97 612 30 30', types: ['Масло'] },
  { name: 'Дон Махсулотлари', phone: '+998 95 509 87 65', types: ['Мука', 'Сахар'] },
];

/** Reliability: share of debt paid on a typical visit; 0 never pays. */
const CLIENTS = [
  { name: 'Ресторан «Самарканд»', phone: '+998 90 111 22 33', weight: 6, reliability: 0.9 },
  { name: 'Кафе «Анхор»', phone: '+998 91 222 33 44', weight: 4, reliability: 0.8 },
  { name: 'Супермаркет Makro (Чиланзар)', phone: '+998 71 200 10 10', weight: 8, reliability: 0.95 },
  { name: 'Магазин «Баракат»', phone: '+998 93 444 55 66', weight: 3, reliability: 0.6 },
  { name: 'Ош маркази «Беш Қозон»', phone: '+998 94 555 66 77', weight: 7, reliability: 0.85 },
  { name: 'Чайхана «Navruz»', phone: '+998 95 666 77 88', weight: 3, reliability: 0.5 },
  { name: 'ИП Каримов', phone: '+998 97 777 88 99', weight: 2, reliability: 0.35 },
  { name: 'Столовая завода «UzAuto»', phone: '+998 99 888 99 00', weight: 5, reliability: 0.9 },
  { name: 'Минимаркет «Ёшлик»', phone: '+998 90 123 45 67', weight: 2, reliability: 0.7 },
  { name: 'Кейтеринг «Тўйхона Плюс»', phone: '+998 91 234 56 78', weight: 4, reliability: 0.75 },
  { name: 'Детский сад №112', phone: '+998 93 345 67 89', weight: 2, reliability: 1 },
  { name: 'Бозор дўкони №45', phone: '+998 94 456 78 90', weight: 3, reliability: 0.4 },
  { name: 'Кафе «Лаззат»', phone: '+998 95 567 89 01', weight: 2, reliability: 0 },
  { name: 'ИП Юсупова', phone: '+998 97 678 90 12', weight: 1, reliability: 0 },
];

const STAFF = [
  { full_name: 'Бахтиёр Назаров', position: 'Водитель', phone: '+998 90 700 10 01' },
  { full_name: 'Дилноза Алимова', position: 'Бухгалтер', phone: '+998 91 700 20 02' },
  { full_name: 'Отабек Холматов', position: 'Кладовщик', phone: '+998 93 700 30 03' },
  { full_name: 'Шахзод Мирзаев', position: 'Торговый представитель', phone: '+998 94 700 40 04' },
];

async function main(): Promise<void> {
  console.log(`Seeding ${START} → ${END}`);

  /* types */
  const types = new Map((await ws.listItemTypes()).map((t) => [t.name, t.id]));
  for (const name of NEW_TYPES) {
    if (!types.has(name)) types.set(name, (await ws.createItemType({ name }, ROOT_USER)).id);
  }

  /* suppliers */
  const supplierIds: string[] = [];
  const supplierForType = new Map<string, string>();
  for (const s of SUPPLIERS) {
    const created = await ws.createSupplier({ name: s.name, phone: s.phone }, ROOT_USER);
    supplierIds.push(created.id);
    for (const type of s.types) if (!supplierForType.has(type)) supplierForType.set(type, created.id);
  }
  const fallbackSupplier = supplierIds[1]!;

  /* products: existing ones join the trading too */
  const products: Product[] = [];
  const typeName = new Map([...types].map(([name, id]) => [id, name]));
  for (const item of await ws.listItems()) {
    const cost = item.price > 0 ? item.price : 12000;
    products.push({
      id: item.id,
      typeId: item.typeId,
      unit: item.unit,
      cost,
      markup: between(1.12, 1.22),
      lot: item.unit === 'шт' ? [10, 60] : [25, 250],
      target: item.unit === 'шт' ? 300 : 2500,
      stock: Math.max(0, item.quantity),
      supplierId: supplierForType.get(typeName.get(item.typeId) ?? '') ?? fallbackSupplier,
    });
  }
  for (const spec of NEW_ITEMS) {
    const typeId = types.get(spec.type)!;
    const item = await ws.createItem({ name: spec.name, typeId, unit: spec.unit }, ROOT_USER);
    products.push({
      id: item.id,
      typeId,
      unit: spec.unit,
      cost: spec.cost,
      markup: between(1.1, 1.25),
      lot: spec.lot,
      target: spec.lot[1] * 8,
      stock: 0,
      supplierId: supplierForType.get(spec.type) ?? fallbackSupplier,
    });
  }

  /* clients and staff */
  const clients = [];
  for (const c of CLIENTS) {
    const created = await ws.createClient({ name: c.name, phone: c.phone }, ROOT_USER);
    clients.push({ ...c, id: created.id, debt: 0, joined: addDays(START, int(0, 300)) });
  }
  const staff = [];
  for (const s of STAFF) {
    staff.push(await staffService.create({ ...s, is_active: true }, ROOT_USER));
  }
  const [driver, bookkeeper, storekeeper, rep] = staff as [
    (typeof staff)[number],
    (typeof staff)[number],
    (typeof staff)[number],
    (typeof staff)[number],
  ];

  const supplierOwed = new Map<string, number>(supplierIds.map((id) => [id, 0]));
  const counts = { incomes: 0, sales: 0, payments: 0, supplierPayments: 0, expenses: 0 };

  /* ── the days ─────────────────────────────────────────────────────── */
  for (let day = START; day <= END; day = addDays(day, 1)) {
    const dow = weekday(day);
    if (dow === 0) continue; // closed on Sunday
    const inflation = 1 + 0.012 * ((Date.parse(day) - Date.parse(START)) / (30 * 86400000));

    // Deliveries: Mondays and Thursdays, topping up whatever is running low.
    if (dow === 1 || dow === 4) {
      for (const p of products) {
        if (p.stock > p.target * 0.45) continue;
        // One product is allowed to run short late in the year, for the low-stock tile.
        if (p === products.at(-1) && progress(day) > 0.93) continue;
        const qty = roundTo(p.target - p.stock, p.unit === 'шт' ? 10 : 50);
        const price = Math.round(p.cost * inflation * between(0.96, 1.05));
        const total = qty * price;
        const paid = chance(0.4) ? total : chance(0.5) ? roundTo(total * between(0.2, 0.6), 100000) : 0;
        await ws.createIncome(
          { itemId: p.id, qty, price, date: day, supplierId: p.supplierId, paidAtIncome: paid },
          actor(),
        );
        p.stock += qty;
        supplierOwed.set(p.supplierId, supplierOwed.get(p.supplierId)! + total - paid);
        counts.incomes++;
      }
    }

    // Sales: more of them as the business grows and in the autumn.
    const expected = (1.3 + 2.2 * progress(day)) * season(day) * (dow === 6 ? 0.6 : 1);
    const nSales = Math.max(0, Math.round(expected + between(-1.2, 1.2)));
    const active = clients.filter((c) => c.joined <= day);
    const weighted = active.flatMap((c) => Array<typeof c>(c.weight).fill(c));
    for (let s = 0; s < nSales && weighted.length > 0; s++) {
      const client = pick(weighted);
      const lines = [];
      const used = new Set<string>();
      for (let l = 0; l < int(1, 3); l++) {
        const p = pick(products);
        if (used.has(p.id)) continue;
        const qty = roundTo(between(p.lot[0], p.lot[1]), p.unit === 'шт' ? 5 : 5);
        if (qty > p.stock) continue;
        used.add(p.id);
        const price = roundTo(p.cost * inflation * p.markup * between(0.98, 1.04), 100);
        lines.push({ itemId: p.id, qty, price, p });
      }
      if (lines.length === 0) continue;
      const total = lines.reduce((sum, l) => sum + l.qty * l.price, 0);
      const paidAtSale =
        client.reliability === 0
          ? chance(0.15) ? roundTo(total * 0.2, 10000) : 0
          : chance(0.45) ? total : chance(0.5) ? roundTo(total * between(0.3, 0.7), 10000) : 0;
      await ws.createSale(
        {
          clientId: client.id,
          date: day,
          paidAtSale: Math.min(paidAtSale, total),
          items: lines.map(({ itemId, qty, price }) => ({ itemId, qty, price })),
        },
        actor(),
      );
      for (const l of lines) l.p.stock -= l.qty;
      client.debt += total - Math.min(paidAtSale, total);
      counts.sales++;
    }

    // Client payments: reliable clients settle often, the rest rarely.
    for (const client of active) {
      if (client.debt < 50000 || client.reliability === 0) continue;
      if (!chance(0.12 * client.reliability)) continue;
      const amount = roundTo(client.debt * between(0.4, 1) * client.reliability, 10000);
      if (amount <= 0 || amount > client.debt) continue;
      await ws.createPayment({ clientId: client.id, amount, date: day }, actor());
      client.debt -= amount;
      counts.payments++;
    }

    // Supplier payments: every other Friday, most of what is owed.
    if (dow === 5 && Number(day.slice(8, 10)) % 14 < 7) {
      for (const id of supplierIds) {
        const owed = supplierOwed.get(id)!;
        if (owed < 500000) continue;
        const amount = roundTo(owed * between(0.6, 0.95), 100000);
        await ws.createSupplierPayment({ supplierId: id, amount, date: day }, ROOT_USER);
        supplierOwed.set(id, owed - amount);
        counts.supplierPayments++;
      }
    }

    // Expenses.
    const spend = async (who: { id: string }, title: string, amount: number, note?: string) => {
      await expenses.create(
        { staff_id: who.id, title, amount: roundTo(amount * inflation, 1000), spent_on: day, note },
        actor(),
      );
      counts.expenses++;
    };
    const dom = Number(day.slice(8, 10));
    if (dom === 1 || (dom === 2 && dow === 1)) {
      await spend(bookkeeper, 'Аренда склада', 6_500_000);
      await spend(bookkeeper, 'Электроэнергия', between(600_000, 1_400_000));
      await spend(bookkeeper, 'Интернет и связь', 350_000);
    }
    if (dom === 5 || (dom === 6 && dow === 1)) {
      for (const person of staff) await spend(person, 'Зарплата', between(4_500_000, 7_000_000));
    }
    if (dow === 2 || dow === 5) await spend(driver, 'Топливо', between(250_000, 600_000));
    if (chance(0.04)) await spend(driver, 'Ремонт автомобиля', between(400_000, 3_000_000));
    if (chance(0.05)) await spend(storekeeper, 'Мешки и упаковка', between(200_000, 900_000));
    if (chance(0.03)) await spend(rep, 'Представительские расходы', between(150_000, 800_000));
    if (chance(0.02)) await spend(storekeeper, 'Ремонт склада', between(500_000, 4_000_000));
  }

  // Low-stock thresholds: two products sit under them today.
  const lowest = [...products].sort((a, b) => a.stock / a.target - b.stock / b.target).slice(0, 2);
  for (const p of lowest) {
    await ws.updateItem(p.id, { minQty: roundTo(p.stock + p.target * 0.3, 10) }, ROOT_USER);
  }
  for (const p of products.filter((x) => !lowest.includes(x)).slice(0, 6)) {
    await ws.updateItem(p.id, { minQty: roundTo(p.target * 0.1, 10) }, ROOT_USER);
  }

  console.log('Done:', counts);
}

try {
  await main();
} finally {
  await pool.end();
}
