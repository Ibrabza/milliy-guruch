import { ipKeyGenerator, MemoryStore, rateLimit } from 'express-rate-limit';
import type { Request } from 'express';

import { HttpError } from '../errors.ts';

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;

/**
 * Held as a module-level reference purely so the integration tests can clear
 * counters between cases -- there is no other way to reach a rate limiter's
 * store once it is inside the middleware.
 */
const loginStore = new MemoryStore();

/**
 * Throttle failed logins per (IP, email) pair.
 *
 * Keying on the pair rather than on either half alone is a compromise between
 * two failure modes:
 *
 *   - IP alone locks an entire office out of the product because one person
 *     fat-fingered their password five times behind a shared NAT;
 *   - email alone hands any anonymous attacker a denial-of-service switch for
 *     any account whose address they can guess, including the root_admin's.
 *
 * The pair means an attacker spraying one account from one address is stopped,
 * while everyone else is unaffected. It does *not* stop a distributed attack
 * from many addresses -- that is a real gap, and the mitigation for it is the
 * argon2 cost plus the absence of any registration endpoint, not this limiter.
 *
 * IMPORTANT: this is an in-memory store. Counters reset on restart and are not
 * shared between instances, so a multi-process deployment multiplies the
 * effective limit by the number of processes. Given the schema already has a
 * `session` table, moving to a Postgres-backed store is the natural upgrade if
 * this is ever run on more than one instance.
 */
export const loginRateLimiter = rateLimit({
  windowMs: WINDOW_MS,
  limit: MAX_FAILURES,
  store: loginStore,

  // Count failures only. A user who logs in successfully on their sixth
  // attempt has proven they are the account holder; holding the earlier typos
  // against them for the rest of the window serves nobody.
  skipSuccessfulRequests: true,

  standardHeaders: 'draft-7',
  legacyHeaders: false,

  keyGenerator: (req: Request): string => {
    // Mounted after validate(), so the body is parsed and the email is already
    // trimmed and lowercased -- `a@b.com` and `A@B.com ` share one bucket
    // rather than getting five attempts each.
    const email = typeof req.body?.email === 'string' ? req.body.email : '<none>';

    // ipKeyGenerator normalises IPv6 to a /56 subnet. Using the raw address
    // would be useless there: a client with a routed prefix can pick a fresh
    // source address for every attempt.
    const ip = ipKeyGenerator(req.ip ?? req.socket.remoteAddress ?? 'unknown');

    return `${ip}|${email}`;
  },

  // Routed through the standard error path so the response shape matches every
  // other error the API produces.
  handler: (_req, _res, next) => {
    next(
      new HttpError(429, 'Too many failed login attempts. Try again later.', {
        code: 'rate_limited',
      }),
    );
  },
});

/** Test-only: drop all login throttling state. */
export async function resetLoginRateLimit(): Promise<void> {
  await loginStore.resetAll();
}
