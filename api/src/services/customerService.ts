/**
 * Customer business logic. Every statement this API runs against `customers`
 * is in this file; the route and controller layers contain no SQL.
 */

import { query } from '../db/pool.ts';
import { CUSTOMER_COLUMNS, CUSTOMER_SORT, type Customer } from '../domain/customer.ts';
import { notFound } from '../errors.ts';
import type {
  CreateCustomerInput,
  ListCustomersQuery,
  UpdateCustomerInput,
} from '../schemas/customers.ts';
import { deleteOrSoftDelete, type DeleteOutcome } from './deletion.ts';
import { Bindings, paginate, type ListResult } from './listQuery.ts';
import { translateWriteConstraints } from './pgErrors.ts';

const UNIQUE_CONSTRAINTS = {
  customers_code_key: {
    field: 'code',
    message: 'A customer with that code already exists',
  },
} as const;

/**
 * Outgoing references: a body field naming a row that does not exist. Reported
 * as a 400 against the field, not a 404 against the customer -- see
 * `unknownReference` in src/errors.ts.
 */
const FOREIGN_KEYS = {
  customers_price_list_id_fkey: {
    field: 'price_list_id',
    message: 'No price list with that id exists',
  },
} as const;

export async function list(params: ListCustomersQuery): Promise<ListResult<Customer>> {
  const bindings = new Bindings();
  const where: string[] = [];

  if (!params.includeDeleted) {
    where.push('c.deleted_at IS NULL');
  }

  if (params.search !== undefined) {
    const term = bindings.bind(`%${params.search}%`);
    where.push(`(c.code ILIKE ${term} OR c.name ILIKE ${term} OR c.tax_id ILIKE ${term})`);
  }

  if (params.is_active !== undefined) {
    where.push(`c.is_active = ${bindings.bind(params.is_active)}`);
  }

  return paginate<Customer>({
    select: CUSTOMER_COLUMNS,
    from: 'customers c',
    where,
    sortExpression: CUSTOMER_SORT[params.sort],
    order: params.order,
    tiebreaker: 'c.id',
    page: params.page,
    pageSize: params.pageSize,
    bindings,
  });
}

/** Soft-deleted customers stay readable by id -- see the note in supplierService. */
export async function findById(id: string): Promise<Customer | null> {
  const { rows } = await query<Customer>(
    `SELECT ${CUSTOMER_COLUMNS} FROM customers c WHERE c.id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

async function requireById(id: string): Promise<Customer> {
  const customer = await findById(id);
  if (customer === null) {
    throw notFound('Customer not found');
  }
  return customer;
}

export async function create(input: CreateCustomerInput): Promise<Customer> {
  try {
    const { rows } = await query<Customer>(
      `INSERT INTO customers AS c
              (code, name, tax_id, phone, email, address,
               credit_limit, payment_terms_days, price_list_id, is_active)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING ${CUSTOMER_COLUMNS}`,
      [
        input.code,
        input.name,
        input.tax_id ?? null,
        input.phone ?? null,
        input.email ?? null,
        input.address ?? null,
        // Passed as a string, never a JS number: see decimalField.
        input.credit_limit,
        input.payment_terms_days,
        input.price_list_id ?? null,
        input.is_active,
      ],
    );

    const created = rows[0];
    if (created === undefined) {
      throw new Error('INSERT ... RETURNING produced no row');
    }
    return created;
  } catch (err) {
    translateWriteConstraints(err, { unique: UNIQUE_CONSTRAINTS, foreignKey: FOREIGN_KEYS });
  }
}

export async function update(id: string, input: UpdateCustomerInput): Promise<Customer> {
  const sets: string[] = [];
  const values: unknown[] = [];

  const assign = (column: string, value: unknown): void => {
    values.push(value);
    sets.push(`${column} = $${values.length}`);
  };

  if (input.code !== undefined) assign('code', input.code);
  if (input.name !== undefined) assign('name', input.name);
  if ('tax_id' in input) assign('tax_id', input.tax_id ?? null);
  if ('phone' in input) assign('phone', input.phone ?? null);
  if ('email' in input) assign('email', input.email ?? null);
  if ('address' in input) assign('address', input.address ?? null);
  if (input.credit_limit !== undefined) assign('credit_limit', input.credit_limit);
  if (input.payment_terms_days !== undefined) {
    assign('payment_terms_days', input.payment_terms_days);
  }
  if ('price_list_id' in input) assign('price_list_id', input.price_list_id ?? null);
  if (input.is_active !== undefined) assign('is_active', input.is_active);

  if (sets.length === 0) {
    return requireById(id);
  }

  values.push(id);

  try {
    const { rows } = await query<Customer>(
      `UPDATE customers AS c
          SET ${sets.join(', ')}
        WHERE c.id = $${values.length}
    RETURNING ${CUSTOMER_COLUMNS}`,
      values,
    );

    const updated = rows[0];
    if (updated === undefined) {
      throw notFound('Customer not found');
    }
    return updated;
  } catch (err) {
    translateWriteConstraints(err, { unique: UNIQUE_CONSTRAINTS, foreignKey: FOREIGN_KEYS });
  }
}

export async function remove(id: string): Promise<DeleteOutcome> {
  await requireById(id);
  return deleteOrSoftDelete('customers', id);
}
