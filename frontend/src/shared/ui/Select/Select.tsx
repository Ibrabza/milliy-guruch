import type { SelectHTMLAttributes } from 'react';

import fieldStyles from '../Field/Field.module.css';

export interface SelectOption {
  value: string;
  label: string;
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
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}
