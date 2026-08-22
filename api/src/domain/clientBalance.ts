/**
 * What a client owes, or has paid in advance.
 *
 * ---------------------------------------------------------------------------
 * Why a debt and a prepayment are two fields and not one signed number
 * ---------------------------------------------------------------------------
 *
 * The arithmetic produces one figure: everything billed minus everything paid.
 * When it comes out negative the client has paid ahead, and there are three
 * ways to report that, two of them bad.
 *
 *   - As a negative debt. "Долг: −500 000" is a sentence nobody says, and it
 *     reads as an error rather than as credit. It is what the Telegram message
 *     printed before this module existed.
 *   - Floored at zero. Truthful about the debt and silent about the money --
 *     the client's 500 000 simply vanishes from every screen, and the first
 *     anybody hears of it is when the client asks where it went.
 *   - As two fields, exactly one of which is non-zero. "Долг 0, предоплата
 *     500 000" is what a person would write, and it cannot be misread.
 *
 * The third is what this returns. `debt` and `prepayment` are never both
 * non-zero, which is the invariant the tests pin.
 */

/** Everything the arithmetic needs, from wherever the caller got it. */
export interface ClientBalanceInput {
  /** From the previous books, via the Excel import. Zero for anybody new. */
  openingTradeTotal: number;
  openingPaid: number;
  /** Totals of the sales and payments this system recorded. */
  sold: number;
  paid: number;
}

export interface ClientBalance {
  /** Billed, ever: the opening figure plus every sale here. */
  totalTrade: number;
  /** Paid, ever: the opening figure plus every payment here. */
  totalPaid: number;
  /**
   * Still owed. Never negative -- an overpayment is a `prepayment`, not a debt
   * with a minus sign.
   */
  debt: number;
  /**
   * Paid in advance: money held against sales that have not happened yet.
   * Never negative, and never non-zero at the same time as `debt`.
   */
  prepayment: number;
}

/**
 * Split the net figure into the two a person would write.
 *
 * Rounded to the сум before the sign is read. Without that, arithmetic on a
 * `numeric(18,2)` can land on -0.004 for a client who is exactly square, and
 * the screen would announce a prepayment of nothing -- technically true and
 * completely useless.
 */
export function clientBalanceOf(input: ClientBalanceInput): ClientBalance {
  const totalTrade = input.openingTradeTotal + input.sold;
  const totalPaid = input.openingPaid + input.paid;
  const net = Math.round(totalTrade - totalPaid);

  return {
    totalTrade,
    totalPaid,
    debt: net > 0 ? net : 0,
    prepayment: net < 0 ? -net : 0,
  };
}
