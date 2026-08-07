import { makeAutoObservable } from 'mobx';

import { isLowStock } from '../shared/lib/calc.ts';
import type {
  CreateIncomeInput,
  CreateItemInput,
  Id,
  Income,
  Item,
  UpdateIncomeInput,
  UpdateItemInput,
} from '../shared/api/types.ts';
import type { DataStore } from './DataStore.ts';

/** How many low-stock cards the warehouse strip shows. Design allows 3–8. */
export const LOW_STOCK_LIMIT = 6;

export class WarehouseStore {
  private readonly data: DataStore;

  constructor(data: DataStore) {
    this.data = data;
    makeAutoObservable<WarehouseStore, 'data'>(this, {
      data: false,
      itemById: false,
      typeName: false,
      incomesForItem: false,
      // Read during render, like the lookups above it, so it must not become an
      // action: MobX runs actions untracked, and the edit-sale dialog would
      // then never re-render when the stock it is checking against moved.
      availableFor: false,
    });
  }

  /** The main table, alphabetical — the order someone scanning a shelf expects. */
  get sortedItems(): Item[] {
    return this.data.items.slice().sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }

  /**
   * The "Заканчивается" strip: emptiest shelves first, capped so the row stays
   * a glance rather than a second table.
   */
  get lowStockItems(): Item[] {
    return this.data.items
      .filter(isLowStock)
      .sort((a, b) => a.quantity - b.quantity)
      .slice(0, LOW_STOCK_LIMIT);
  }

  get hasLowStock(): boolean {
    return this.lowStockItems.length > 0;
  }

  get itemTypes() {
    return this.data.itemTypes;
  }

  /** Options for every item picker, in the same order as the warehouse table. */
  get itemOptions() {
    return this.sortedItems.map((item) => ({ value: item.id, label: item.name }));
  }

  get itemTypeOptions() {
    return this.data.itemTypes.map((type) => ({ value: type.id, label: type.name }));
  }

  itemById(id: Id | undefined): Item | undefined {
    return this.data.itemById(id);
  }

  typeName(typeId: Id): string {
    return this.data.typeName(typeId);
  }

  /** Delivery log for one item, newest first. */
  incomesForItem(itemId: Id): Income[] {
    return this.data.incomesForItem(itemId).sort((a, b) => b.date.localeCompare(a.date));
  }

  addItem(input: CreateItemInput) {
    return this.data.addItem(input);
  }

  addItemType(name: string) {
    return this.data.addItemType({ name });
  }

  addIncome(input: CreateIncomeInput) {
    return this.data.addIncome(input);
  }

  /* ── corrections, root permission only ──────────────────────────────── */

  updateItem(itemId: Id, input: UpdateItemInput) {
    return this.data.updateItem(itemId, input);
  }

  removeItem(itemId: Id) {
    return this.data.removeItem(itemId);
  }

  updateIncome(incomeId: Id, input: UpdateIncomeInput) {
    return this.data.updateIncome(incomeId, input);
  }

  removeIncome(incomeId: Id) {
    return this.data.removeIncome(incomeId);
  }

  /**
   * How much of an item could a sale ask for, given what it already holds.
   *
   * Editing a sale is a diff against what is stored, so a line may keep or
   * raise its quantity as far as the shelf plus its own current claim — the
   * same sum the server checks before it refuses with `409`.
   */
  availableFor(itemId: Id, committed = 0): number {
    return (this.itemById(itemId)?.quantity ?? 0) + committed;
  }
}
