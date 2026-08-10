import { z } from 'zod';

import { STAFF_SORT_KEYS } from '../domain/staff.ts';
import { idParams, listQueryBase, optionalBooleanQuery, sortField } from './common.ts';

export const staffIdParams = idParams('Staff id');

const fullNameField = z
  .string()
  .trim()
  .min(1, { message: 'Имя обязательно' })
  .max(200, { message: 'Имя не может быть длиннее 200 символов' });

/**
 * Nullable text. `null` clears the column; an empty string becomes `null`
 * rather than being stored, because a column holding '' and a column holding
 * NULL mean the same thing to a reader, and having both guarantees some query
 * eventually checks for only one of them. Same rule as `address` on warehouses.
 */
const optionalText = (label: string, max: number) =>
  z
    .string()
    .trim()
    .max(max, { message: `${label} не может быть длиннее ${max} символов` })
    .transform((value) => (value.length === 0 ? null : value))
    .nullable();

export const createStaffSchema = z.object({
  full_name: fullNameField,
  position: optionalText('Должность', 100).optional(),
  phone: optionalText('Телефон', 50).optional(),
  // Defaults to true at the column; repeated here so the created row's shape is
  // decided by the schema a reader is already looking at.
  is_active: z.boolean().default(true),
});

/**
 * Every field optional -- this is a PATCH, so an absent key means "leave it
 * alone" while an explicit `null` on a nullable column means "clear it".
 *
 * The refine rejects `{}`, which is almost always a misspelled field name and
 * would otherwise answer 200 having changed nothing.
 */
export const updateStaffSchema = z
  .object({
    full_name: fullNameField.optional(),
    position: optionalText('Должность', 100).optional(),
    phone: optionalText('Телефон', 50).optional(),
    is_active: z.boolean().optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: 'Укажите хотя бы одно поле: full_name, position, phone, is_active',
  });

export const listStaffQuery = z.object({
  ...listQueryBase,
  sort: sortField(STAFF_SORT_KEYS, 'full_name'),
  /** Absent means "no filter", so both active and inactive staff are listed. */
  is_active: optionalBooleanQuery('is_active'),
});

export type CreateStaffInput = z.infer<typeof createStaffSchema>;
export type UpdateStaffInput = z.infer<typeof updateStaffSchema>;
export type ListStaffQuery = z.infer<typeof listStaffQuery>;
