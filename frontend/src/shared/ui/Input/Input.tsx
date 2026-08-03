import type { InputHTMLAttributes, Ref } from 'react';

import fieldStyles from '../Field/Field.module.css';

interface IInput extends InputHTMLAttributes<HTMLInputElement> {
  /** Tabular digits, and no spinner arrows on number fields. */
  numeric?: boolean;
  /** Tighter padding, for controls that sit inside a table row. */
  dense?: boolean;
  /**
   * React 19 passes `ref` as an ordinary prop, so no forwardRef wrapper is
   * needed. The masked inputs use it to put the caret back after a reformat.
   */
  ref?: Ref<HTMLInputElement>;
}

/** Text, number, date and tel input, styled as the system's single control. */
export default function Input({ numeric, dense, className, ref, ...rest }: IInput) {
  const classes = [
    fieldStyles.control,
    numeric ? fieldStyles.numeric : '',
    dense ? fieldStyles.dense : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return <input {...rest} ref={ref} className={classes} />;
}
