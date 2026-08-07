import { ApiError } from '../api/index.ts';

/**
 * What to show a person when a write fails.
 *
 * The wholesale routes answer in Russian, written for the counter staff rather
 * than for API callers, so their messages are surfaced as they arrive — a `409`
 * on a delivery names the quantities that are actually on the shelf, which is
 * more use than anything that could be substituted for it. The transport
 * failures this client raises are already Russian too.
 *
 * `forbidden` is the one case worth rewording: the server's phrasing is aimed
 * at whoever wrote the request, and a user who sees this has hit a control that
 * should not have been on their screen — so it says what to do about it.
 */
export function describeError(cause: unknown, fallback: string): string {
  if (!(cause instanceof ApiError)) return fallback;
  if (cause.code === 'forbidden') {
    return 'Недостаточно прав: изменять и удалять записи может только пользователь с правом root';
  }
  return cause.message || fallback;
}
