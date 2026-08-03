import type { ProductWarehouseBalance } from '../services/stockService.ts';

/**
 * Units a product can be stocked in. Mirrors the `unit_of_measure` enum from
 * migration 0001 -- adding a value there means adding it here, and the zod enum
 * built from this list is what stops an unknown unit reaching the database as a
 * failed cast.
 */
export const UNITS_OF_MEASURE = [
  'pcs',
  'box',
  'pack',
  'pallet',
  'kg',
  'g',
  'ton',
  'l',
  'ml',
  'm',
  'cm',
] as const;

export type UnitOfMeasure = (typeof UNITS_OF_MEASURE)[number];

/**
 * Products. Ids are strings -- see the note in ./warehouse.ts.
 *
 * Every `numeric` column is typed as a string for the reason set out in
 * ./customer.ts: node-postgres hands them over as exact decimal strings, and a
 * price is the last thing that should be rounded on its way to a screen.
 */
export interface Product {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  description: string | null;
  category_id: string;
  primary_supplier_id: string | null;
  unit_of_measure: UnitOfMeasure;
  base_price: string;
  default_cost: string;
  reorder_point: string;
  is_active: boolean;
  deleted_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

/**
 * A product with its per-warehouse stock attached, as returned when the caller
 * asks for `?include=balances`.
 *
 * `balances` is always an array and never absent when it was asked for: a
 * product held nowhere gets `[]` rather than a missing key, so a client does
 * not need two code paths to render "no stock".
 */
export interface ProductWithBalances extends Product {
  balances: ProductBalance[];
}

/** One warehouse's stock of one product, as it appears in a response. */
export interface ProductBalance {
  warehouse_id: string;
  warehouse_code: string;
  warehouse_name: string;
  quantity: string;
  reserved: string;
  available: string;
}

/** Map the stock service's shape onto the response shape. */
export function toProductBalance(level: ProductWarehouseBalance): ProductBalance {
  return {
    warehouse_id: level.warehouseId,
    warehouse_code: level.warehouseCode,
    warehouse_name: level.warehouseName,
    quantity: level.quantity,
    reserved: level.reserved,
    available: level.available,
  };
}

/** Qualified with the `p` alias used throughout productService. */
export const PRODUCT_COLUMNS = `
  p.id,
  p.sku,
  p.barcode,
  p.name,
  p.description,
  p.category_id,
  p.primary_supplier_id,
  p.unit_of_measure,
  p.base_price,
  p.default_cost,
  p.reorder_point,
  p.is_active,
  p.deleted_at,
  p.created_at,
  p.updated_at
` as const;

export const PRODUCT_SORT = {
  sku: 'lower(p.sku)',
  name: 'lower(p.name)',
  base_price: 'p.base_price',
  default_cost: 'p.default_cost',
  reorder_point: 'p.reorder_point',
  is_active: 'p.is_active',
  created_at: 'p.created_at',
  updated_at: 'p.updated_at',
} as const satisfies Record<string, string>;

export type ProductSortKey = keyof typeof PRODUCT_SORT;

export const PRODUCT_SORT_KEYS = [
  'sku',
  'name',
  'base_price',
  'default_cost',
  'reorder_point',
  'is_active',
  'created_at',
  'updated_at',
] as const satisfies readonly ProductSortKey[];
