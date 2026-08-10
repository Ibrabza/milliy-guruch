/**
 * The Telegram message a sale produces.
 *
 * Pure formatting, deliberately separated from the code that sends it. The
 * transport has a network call in it and cannot be tested without one; this has
 * all the decisions in it -- what a line reads like, how money is punctuated,
 * what happens when a name contains an angle bracket -- and can be tested
 * exhaustively with no I/O at all.
 */

/** One line of the sale, already resolved to a name the reader will recognise. */
export interface NotifiedSaleLine {
  name: string;
  unit: string;
  qty: number;
  price: number;
}

export interface NotifiedSale {
  clientName: string;
  /** ISO calendar date, `YYYY-MM-DD`. */
  date: string;
  lines: NotifiedSaleLine[];
  /** Handed over at the till against this sale. */
  paidAtSale: number;
  /**
   * What the client owes across every sale after this one, or `null` when it
   * could not be determined.
   *
   * Null rather than zero on failure: "this customer owes nothing" is a
   * statement somebody might act on, and it must never be something the message
   * says by accident. The line is omitted instead.
   */
  clientBalance: number | null;
}

/**
 * Telegram's HTML parse mode, which needs exactly three characters escaped.
 *
 * HTML rather than MarkdownV2 on purpose. MarkdownV2 requires escaping eighteen
 * characters including `.`, `-` and `!`, all of which occur naturally in
 * product names and phone numbers; one missed escape is a 400 from Telegram and
 * a message nobody receives. Three characters is a rule that can be got right.
 */
export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Money as the counter writes it: `150 000`, grouped with non-breaking spaces
 * so Telegram cannot wrap a number across two lines.
 *
 * Fractions are dropped rather than rounded down -- UZS has no minor unit in
 * practice, every amount in this system is whole, and printing `.00` on every
 * line would be noise. A fractional value would be a bug upstream, and showing
 * it truncated here would hide it; `Math.round` at least reports the nearest
 * true figure.
 */
export function formatMoney(value: number): string {
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/**
 * Quantities keep their fraction -- 2.5 кг is a real quantity, where 2.5 сум is
 * not -- and are deliberately *not* grouped: a four-digit quantity is rare and
 * `1 000 кг` beside `1 000` сум makes the two harder to tell apart, not easier.
 */
function formatQty(value: number): string {
  return String(value);
}

export function saleTotal(lines: readonly NotifiedSaleLine[]): number {
  return lines.reduce((sum, line) => sum + line.qty * line.price, 0);
}

/**
 * The message body, in Telegram HTML.
 *
 * Written for the person reading it on a phone in a warehouse: who bought, what
 * they took, what it came to, what they handed over, and what is still owed.
 * Everything else a reader might want is in the app.
 *
 * The debt line is the point of the whole message, so it is last and it is
 * bold -- a group chat is skimmed, not read, and the number that changes
 * somebody's afternoon should be the one their eye lands on.
 */
export function formatSaleMessage(sale: NotifiedSale): string {
  const total = saleTotal(sale.lines);
  const owedOnSale = total - sale.paidAtSale;

  const lines = sale.lines.map(
    (line) =>
      `• ${escapeHtml(line.name)} — ${formatQty(line.qty)} ${escapeHtml(line.unit)} × ` +
      `${formatMoney(line.price)} = ${formatMoney(line.qty * line.price)}`,
  );

  const parts = [
    '🧾 <b>Новая продажа</b>',
    '',
    `<b>Клиент:</b> ${escapeHtml(sale.clientName)}`,
    `<b>Дата:</b> ${escapeHtml(sale.date)}`,
    '',
    ...lines,
    '',
    `<b>Сумма:</b> ${formatMoney(total)} сум`,
    `<b>Оплачено:</b> ${formatMoney(sale.paidAtSale)} сум`,
    `<b>Долг по продаже:</b> ${formatMoney(owedOnSale)} сум`,
  ];

  // Omitted rather than shown as zero when unknown -- see the note on
  // clientBalance. A reader who does not see the line knows it is missing; a
  // reader who sees "0" believes it.
  if (sale.clientBalance !== null) {
    parts.push(`<b>Общий долг клиента:</b> ${formatMoney(sale.clientBalance)} сум`);
  }

  return parts.join('\n');
}
