import type { ButtonHTMLAttributes, ReactNode } from 'react';

import styles from './Button.module.css';

/**
 * `primary` and `secondary` keep the app's established pill styling untouched.
 * `ghost` and `icon` are additions the wholesale screens need — the back links
 * above every detail page, and the row-delete control in the new-sale table —
 * and they leave how the first two render alone.
 *
 * `danger` is the confirm button of a delete dialog, and only that: it is filled
 * red so the destructive choice never sits in the same clothes as «Отмена»
 * beside it.
 */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'icon' | 'danger';

interface IButton extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'> {
  text?: string;
  children?: ReactNode;
  /** Visual variant. Named `type` to stay compatible with the original API. */
  type: ButtonVariant;
  /** Stretches the button across its container, for form submits. */
  block?: boolean;
  /**
   * Makes this the form's submit control, so Enter in any field triggers it.
   * Opt-in, because most buttons here sit in plain divs rather than a form.
   */
  submit?: boolean;
}

export default function Button({ text, children, type, block, submit, className, ...rest }: IButton) {
  const classes = [styles.button, styles[type], block ? styles.block : '', className ?? '']
    .filter(Boolean)
    .join(' ');

  return (
    // Defaults to `button`: most of these sit in plain divs and grids, and an
    // implicit `submit` would reload the page if one were placed in a <form>.
    <button {...rest} type={submit ? 'submit' : 'button'} className={classes}>
      {children ?? <span>{text}</span>}
    </button>
  );
}
