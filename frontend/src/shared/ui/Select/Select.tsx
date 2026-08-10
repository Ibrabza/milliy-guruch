import type { SelectHTMLAttributes } from 'react';

import fieldStyles from '../Field/Field.module.css';

export interface SelectOption {
  value: string;
  label: string;
  /**
   * Present but unpickable. Kept in the list rather than filtered out so the
   * absence is visible — an item that is out of stock is a different thing from
   * an item that does not exist, and dropping it silently just makes people
   * hunt for it.
   */
  disabled?: boolean;
}

interface ISelect extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'children'> {
  options: readonly SelectOption[];
  /** Leading empty option, e.g. "Выберите товар…". Omit for a required choice. */
  placeholder?: string;
  /** Tighter padding, for controls that sit inside a table row. */
  dense?: boolean;
}

export default function Select({ options, placeholder, dense, className, ...rest }: ISelect) {
  const classes = [fieldStyles.control, dense ? fieldStyles.dense : '', className ?? '']
    .filter(Boolean)
    .join(' ');

  return (
    <select {...rest} className={classes}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((option) => (
        <option key={option.value} value={option.value} disabled={option.disabled}>
          {option.label}
        </option>
      ))}
    </select>
  );
}
