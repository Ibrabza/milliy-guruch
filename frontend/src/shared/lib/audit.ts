import type { AuditAction, AuditEntity } from '../api/audit.service.ts';
import type { TagTone } from '../ui/Tag/Tag.tsx';

export const ACTION_LABELS: Record<AuditAction, string> = {
  create: 'Создание',
  update: 'Изменение',
  delete: 'Удаление',
  import: 'Импорт',
};

/** Colour backs the word up; it never stands in for it. */
export const ACTION_TONES: Record<AuditAction, TagTone> = {
  create: 'success',
  update: 'accent',
  delete: 'danger',
  import: 'warn',
};

export const ENTITY_LABELS: Record<AuditEntity, string> = {
  sale: 'Продажа',
  income: 'Поступление',
  client_payment: 'Оплата клиента',
  supplier_payment: 'Оплата поставщику',
  expense: 'Расход',
  staff: 'Сотрудник',
  client: 'Клиент',
  supplier: 'Поставщик',
  item: 'Товар',
  item_type: 'Тип товара',
  settings: 'Настройки',
  warehouse: 'Место хранения',
};

/**
 * Snapshot keys in Russian. The snapshots are the API's own JSON, so the keys
 * come in both camelCase (the counter API) and snake_case (the rest). A key
 * missing here is shown as it is, which is ugly but never wrong.
 */
export const FIELD_LABELS: Record<string, string> = {
  id: 'ID',
  name: 'Название',
  title: 'Назначение',
  full_name: 'ФИО',
  fullName: 'ФИО',
  position: 'Должность',
  phone: 'Телефон',
  address: 'Адрес',
  note: 'Примечание',
  comment: 'Комментарий',
  description: 'Описание',
  email: 'Email',
  date: 'Дата',
  spent_on: 'Дата расхода',
  amount: 'Сумма',
  price: 'Цена',
  basePrice: 'Базовая цена',
  base_price: 'Базовая цена',
  total: 'Итого',
  qty: 'Количество',
  quantity: 'Количество',
  minQty: 'Минимальный остаток',
  min_qty: 'Минимальный остаток',
  unit: 'Единица',
  sku: 'Артикул',
  typeId: 'Тип товара',
  type_id: 'Тип товара',
  itemId: 'Товар',
  item_id: 'Товар',
  clientId: 'Клиент',
  client_id: 'Клиент',
  supplierId: 'Поставщик',
  supplier_id: 'Поставщик',
  staff_id: 'Сотрудник',
  staff_name: 'Сотрудник',
  warehouse_id: 'Место хранения',
  items: 'Позиции',
  paidAtSale: 'Оплачено при продаже',
  paidAtIncome: 'Оплачено при поступлении',
  method: 'Способ оплаты',
  is_active: 'Активен',
  isActive: 'Активен',
  expenses_total: 'Сумма расходов',
  expenses_count: 'Число расходов',
  openingBalance: 'Начальный баланс',
  opening_balance: 'Начальный баланс',
  created_at: 'Создано',
  updated_at: 'Изменено',
  createdAt: 'Создано',
  updatedAt: 'Изменено',
  deleted_at: 'Удалено',
  outcome: 'Результат',
  via: 'Через',
  fileRows: 'Строк в файле',
  created: 'Создано',
  updated: 'Обновлено',
  skipped: 'Пропущено',
  imported: 'Импортировано',
  salesCreated: 'Создано продаж',
  linesImported: 'Импортировано строк',
  totalValue: 'Общая сумма',
  suppliersCreated: 'Создано поставщиков',
};

export function fieldLabel(key: string): string {
  return FIELD_LABELS[key] ?? key;
}
