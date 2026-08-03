import connectPgSimple from 'connect-pg-simple';
import session from 'express-session';
import type { RequestHandler } from 'express';

import { config } from './config/env.ts';
import { pool, query } from './db/pool.ts';

const PgSession = connectPgSimple(session);

export const sessionStore = new PgSession({
  pool,
  tableName: 'session',
  // The table is created by migrations/0013_auth.sql. Letting the library
  // create it instead would put one table outside schema_migrations, where the
  // migration runner's checksum tracking cannot see it.
  createTableIfMissing: false,
  // Expired rows are reaped by the store on a timer. Disabled under test: the
  // interval keeps the event loop alive and the suite would hang on exit.
  pruneSessionInterval: config.isTest ? false : 60,
});

export const sessionMiddleware: RequestHandler = session({
  name: config.session.cookieName,
  secret: config.session.secret,
  store: sessionStore,

  // Don't rewrite a session that no handler touched...
  resave: false,
  // ...and don't create a row for every anonymous request that merely looked at
  // the API. Without this, an unauthenticated scan of /api/health would insert
  // a session row per request.
  saveUninitialized: false,

  // Rolling expiry: reset maxAge on every response, giving the sliding 12-hour
  // idle window. This is what makes `resave: false` safe to combine with a
  // timeout -- rolling forces the store write on its own.
  rolling: true,

  cookie: {
    httpOnly: true, // not readable from document.cookie, so XSS cannot lift it
    sameSite: 'lax', // blocks cross-site POSTs from carrying the cookie (CSRF)
    secure: config.isProduction, // HTTPS-only in prod; would break plain-HTTP dev
    maxAge: config.session.idleTimeoutMs,
    path: '/',
  },
});

/**
 * Log a user out of every session, immediately.
 *
 * This is the half of revocation that JWTs cannot do. Called when an account is
 * deactivated, when its role changes, and when an admin resets its password.
 *
 * Note that requireAuth *also* revalidates against the users table on every
 * request, so access is already cut off without this. Deleting the rows is
 * belt-and-braces: it stops dead sessions accumulating until their natural
 * expiry, and it means the guarantee does not rest on a single mechanism.
 *
 * @param userId The user whose sessions should be destroyed.
 * @param exceptSid Session id to keep -- used when a user changes their own
 *   password, where logging them out of the request they are currently making
 *   would be hostile.
 * @returns How many sessions were destroyed.
 */
export async function destroyUserSessions(userId: string, exceptSid?: string): Promise<number> {
  // The `sess ->> 'userId'` expression must stay in sync with the index in
  // 0013_auth.sql, and with the SessionData shape in src/types/express.d.ts.
  const { rowCount } =
    exceptSid === undefined
      ? await query(`DELETE FROM session WHERE sess ->> 'userId' = $1`, [userId])
      : await query(`DELETE FROM session WHERE sess ->> 'userId' = $1 AND sid <> $2`, [
          userId,
          exceptSid,
        ]);

  return rowCount ?? 0;
}

/**
 * Promise wrapper around req.session.destroy, which is callback-based.
 */
export function destroySession(sess: session.Session): Promise<void> {
  return new Promise((resolve, reject) => {
    sess.destroy((err) => (err ? reject(err) : resolve()));
  });
}

/**
 * Promise wrapper around req.session.regenerate.
 *
 * Called on successful login to swap in a fresh session id. Without it, a
 * session id an attacker planted in the victim's browser before login would
 * still be valid after -- session fixation.
 */
export function regenerateSession(sess: session.Session): Promise<void> {
  return new Promise((resolve, reject) => {
    sess.regenerate((err) => (err ? reject(err) : resolve()));
  });
}

/**
 * Promise wrapper around req.session.save.
 *
 * Login must await this: without it the response can be written before the
 * session row is committed, and a fast follow-up request would arrive at a
 * session id the store has never heard of.
 */
export function saveSession(sess: session.Session): Promise<void> {
  return new Promise((resolve, reject) => {
    sess.save((err) => (err ? reject(err) : resolve()));
  });
}
