import type { ChangeEvent, InputHTMLAttributes } from 'react';
import { useLayoutEffect, useRef } from 'react';

import {
  applySeparatorDelete,
  caretLeavingDigits,
  countDigits,
  isBackspaceEvent,
} from '../../lib/mask.ts';
import { formatPhone, nationalPhoneDigits } from '../../lib/phone.ts';
import Input from '../Input/Input.tsx';

type PassthroughProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'value' | 'onChange' | 'type' | 'inputMode' | 'placeholder'
>;

interface IPhoneInput extends PassthroughProps {
  /**
   * The formatted number, `+998 90 123 45 67` — which is exactly how phone
   * numbers are already stored, so nothing has to unpack it to display a
   * client's contact details.
   */
  value: string;
  onValueChange: (formatted: string) => void;
}

/**
 * An Uzbek phone number, masked as `+998 90 123 45 67`.
 *
 * The `+998` is written by the mask rather than typed, and appears with the
 * first digit. An empty field stays genuinely empty so the placeholder shows,
 * instead of presenting a bare country code that reads like a filled-in value.
 */
export default function PhoneInput({ value, onValueChange, ...rest }: IPhoneInput) {
  const inputRef = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null);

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

    const national = applySeparatorDelete(
      nationalPhoneDigits(raw),
      nationalPhoneDigits(value),
      digitsAfterCaret,
      isBackspaceEvent(event),
    );

    const formatted = formatPhone(national);
    caret.current = caretLeavingDigits(formatted, digitsAfterCaret);
    onValueChange(formatted);
  };

  return (
    <Input
      {...rest}
      ref={inputRef}
      type="tel"
      inputMode="tel"
      placeholder="+998 90 123 45 67"
      value={value}
      onChange={handleChange}
    />
  );
}
