/**
 * Shared machinery for inputs that reformat as you type.
 *
 * The hard part of a masked input is not the formatting, it is the caret: after
 * every keystroke React replaces the value, and the browser drops the caret at
 * the end. Typing a digit into the middle of a number would send the cursor to
 * the far right on every press.
 *
 * The fix is to anchor the caret to the digits *after* it rather than to a
 * character offset. A separator appearing or disappearing to the left changes
 * the offset but never that count, so the caret stays put through a reformat.
 */

export function isDigit(char: string): boolean {
  return char >= '0' && char <= '9';
}

export function countDigits(value: string): number {
  let count = 0;
  for (const char of value) {
    if (isDigit(char)) count += 1;
  }
  return count;
}

/** `1234567` → `1 234 567`. Groups of three from the right. */
export function groupDigits(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/**
 * The offset in `formatted` that leaves exactly `digitsAfter` digits to its
 * right — the position the caret should be restored to.
 */
export function caretLeavingDigits(formatted: string, digitsAfter: number): number {
  if (digitsAfter <= 0) return formatted.length;

  let seen = 0;
  for (let index = formatted.length - 1; index >= 0; index -= 1) {
    if (isDigit(formatted[index])) {
      seen += 1;
      if (seen === digitsAfter) return index;
    }
  }
  return 0;
}

/**
 * Backspace on a separator, resolved.
 *
 * Deleting the space in `1 234` removes a character the mask immediately puts
 * back, so the field appears frozen and the key does nothing. What the user
 * meant was to delete the digit the separator was standing in front of, so when
 * a deletion leaves the digits unchanged, this drops that digit instead.
 */
export function applySeparatorDelete(
  digits: string,
  previousDigits: string,
  digitsAfterCaret: number,
  isBackspace: boolean,
): string {
  if (!isBackspace || digits !== previousDigits) return digits;

  const target = digits.length - digitsAfterCaret - 1;
  if (target < 0) return digits;
  return digits.slice(0, target) + digits.slice(target + 1);
}

/** True when the change that produced this event was a backspace. */
export function isBackspaceEvent(event: { nativeEvent: Event }): boolean {
  return (event.nativeEvent as InputEvent).inputType === 'deleteContentBackward';
}
