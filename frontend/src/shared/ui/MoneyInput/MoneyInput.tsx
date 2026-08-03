import type { ChangeEvent, InputHTMLAttributes } from 'react';
import { useLayoutEffect, useRef } from 'react';

import {
  applySeparatorDelete,
  caretLeavingDigits,
  countDigits,
  groupDigits,
  isBackspaceEvent,
} from '../../lib/mask.ts';
import Input from '../Input/Input.tsx';

/** Enough for any sum this business will type, and a stop on absurd paste. */
const MAX_DIGITS = 15;

type PassthroughProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'value' | 'onChange' | 'type' | 'inputMode'
>;

interface IMoneyInput extends PassthroughProps {
  /**
   * Bare digits — `"1234567"`, never `"1 234 567"`.
   *
   * The separator is a display concern and is deliberately kept out of the
   * value: callers run this through `parseNumber`, and `Number("1 234 567")` is
   * `NaN`. What is stored stays a number that was typed.
   */
  value: string;
  onValueChange: (digits: string) => void;
  /** Tighter padding, for controls that sit inside a table row. */
  dense?: boolean;
}

/**
 * A sum in UZS, grouped as `1 234 567` while it is typed.
 *
 * Text rather than `type="number"`: a number input refuses any value containing
 * a space, so a grouped one could not be displayed at all. `inputMode="numeric"`
 * still brings up the digit keypad on a phone.
 *
 * Whole сум only, matching the domain — the currency has no minor unit in
 * practice and every price in the system is an integer.
 */
export default function MoneyInput({ value, onValueChange, dense, ...rest }: IMoneyInput) {
  const inputRef = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null);

  // Restored after React has written the reformatted value, or the browser
  // leaves the caret at the end of the field on every keystroke.
  useLayoutEffect(() => {
    if (caret.current !== null && inputRef.current) {
      inputRef.current.setSelectionRange(caret.current, caret.current);
      caret.current = null;
    }
  });

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value;
    const position = event.target.selectionStart ?? raw.length;
    const digitsAfterCaret = countDigits(raw.slice(position));

    let digits = applySeparatorDelete(
      raw.replace(/\D/g, ''),
      value,
      digitsAfterCaret,
      isBackspaceEvent(event),
    ).slice(0, MAX_DIGITS);

    // `007` is the same sum as `7`; a lone `0` is a real value and survives.
    digits = digits.replace(/^0+(?=\d)/, '');

    caret.current = caretLeavingDigits(groupDigits(digits), digitsAfterCaret);
    onValueChange(digits);
  };

  return (
    <Input
      {...rest}
      ref={inputRef}
      numeric
      dense={dense}
      type="text"
      inputMode="numeric"
      value={groupDigits(value)}
      onChange={handleChange}
    />
  );
}
