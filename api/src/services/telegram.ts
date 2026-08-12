/**
 * Telegram transport.
 *
 * =============================================================================
 * The rule this file exists to enforce: a notification failure must never fail
 * a sale.
 * =============================================================================
 *
 * The sale is the thing that matters. It has already been committed by the time
 * anything here runs -- stock has moved, the ledger has a row, the customer has
 * walked out with the goods. If Telegram is down, or the token has been
 * revoked, or the group has been deleted, the *only* correct behaviour is to
 * log it and carry on. Rolling the sale back because a chat message did not
 * send would be an outage caused entirely by the notifier.
 *
 * So every export here swallows its errors. That is normally a bad instinct and
 * it is deliberate in this one file, which is why the swallowing is here rather
 * than at the call site: a future caller cannot forget to do it.
 */

import { config } from '../config/env.ts';

/**
 * Telegram is a third party over the public internet. Without a deadline a
 * hung connection would hold a request handler open for the operating system's
 * default TCP timeout -- minutes -- and the sale response would sit behind it.
 */
const TIMEOUT_MS = 5000;

/**
 * The send function, indirected through a variable so tests can replace it.
 *
 * The alternative -- passing a transport into every caller -- would spread a
 * test seam through the service layer for the benefit of one file. This keeps
 * the seam here, next to the thing it exists to stub.
 */
export type Sender = (text: string) => Promise<void>;

/**
 * Post to the configured chat.
 *
 * Never throws. A non-2xx from Telegram is logged with its body, because the
 * body is where Telegram explains itself -- "chat not found" and "bot was
 * kicked from the group" are the two failures worth reading, and both are
 * configuration problems that a bare status code would not identify.
 */
async function post(text: string): Promise<void> {
  const url = `https://api.telegram.org/bot${config.telegram.botToken}/sendMessage`;

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: config.telegram.chatId,
        text,
        parse_mode: 'HTML',
        // The message is self-contained; a link preview would push the numbers
        // off a phone screen.
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    if (!response.ok) {
      // Read the body before logging: Telegram returns a JSON description that
      // names the actual problem. Guarded because a body that cannot be read is
      // not a reason to throw from a function that promises not to.
      const detail = await response.text().catch(() => '<unreadable body>');
      console.error(
        `[telegram] sendMessage failed: ${response.status} ${response.statusText} ${detail}`,
      );
    }
  } catch (err) {
    // Network error, DNS failure, or the 5s deadline. All the same to the
    // caller: the sale happened, the message did not.
    console.error('[telegram] sendMessage failed:', err instanceof Error ? err.message : err);
  }
}

/**
 * A stub installed by a test, if any.
 *
 * `undefined` -- the normal state -- means "use the real transport, if the
 * credentials are there". A stub is an explicit override and therefore takes
 * precedence over `config.telegram.enabled`: a test that installs one wants to
 * observe what would have been sent, and the suite deliberately reports
 * `enabled === false` so that nothing ever reaches the network by accident.
 */
let override: Sender | undefined;

/**
 * Replace the transport. Tests only.
 *
 * Returns the previous stub so a test can restore it, which matters because the
 * module is imported once per process and a leaked stub would silently apply to
 * every later test in the file.
 */
export function setSender(next: Sender | undefined): Sender | undefined {
  const previous = override;
  override = next;
  return previous;
}

/**
 * Send a message, or do nothing if Telegram is not configured.
 *
 * "Not configured" is the normal state in development and is always the state
 * under test, so it is silent rather than logged -- a warning on every sale in
 * every test run is noise that trains people to ignore the log.
 */
export async function sendMessage(text: string): Promise<void> {
  if (override !== undefined) {
    await override(text);
    return;
  }

  if (!config.telegram.enabled) return;
  await post(text);
}

/** Whether a message would actually be sent. Used by the health/diagnostic path. */
export function isConfigured(): boolean {
  return config.telegram.enabled;
}
