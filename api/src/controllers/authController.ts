import type { Request, Response } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';

import { unauthorized } from '../errors.ts';
import type { LoginInput } from '../schemas/auth.ts';
import { authenticate, recordLogin } from '../services/authService.ts';
import { destroySession, regenerateSession, saveSession } from '../session.ts';
import { config } from '../config/env.ts';

/**
 * POST /api/auth/login
 */
export async function login(
  req: Request<ParamsDictionary, unknown, LoginInput>,
  res: Response,
): Promise<void> {
  const { email, password } = req.body;

  // Throws the generic 401 on any failure; see authService.authenticate.
  const user = await authenticate(email, password);

  // Fresh session id on privilege change. If an attacker managed to fixate a
  // known session id in the victim's browser beforehand, that id is discarded
  // here and never becomes an authenticated one.
  await regenerateSession(req.session);

  // The session holds the id and nothing else -- role and is_active are re-read
  // from the database on every request. See src/types/express.d.ts.
  req.session.userId = user.id;

  // Await the store write before responding. Otherwise the response (and the
  // Set-Cookie) can reach the client before the session row is committed, and
  // an immediately following request would present a session id the store has
  // never seen.
  await saveSession(req.session);

  await recordLogin(user.id);

  res.json({ user });
}

/**
 * POST /api/auth/logout
 *
 * Idempotent: logging out without a session is a success, not an error. The
 * caller's intent -- "I should not be logged in" -- is satisfied either way.
 */
export async function logout(req: Request, res: Response): Promise<void> {
  if (req.session !== undefined) {
    await destroySession(req.session);
  }

  // Without this the browser keeps sending a cookie whose session row is gone.
  // Harmless but noisy, and it makes "am I logged out?" ambiguous when
  // debugging. The options must match those the cookie was set with or the
  // browser treats it as a different cookie and ignores the clear.
  res.clearCookie(config.session.cookieName, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProduction,
    path: '/',
  });

  res.status(204).end();
}

/**
 * GET /api/auth/me
 */
export function me(req: Request, res: Response): void {
  // Unreachable behind the gate, which resolves req.user or fails with 401
  // before any handler runs. Present so this stays correct if it is ever
  // mounted somewhere else.
  if (req.user === undefined) {
    throw unauthorized();
  }

  res.json({ user: req.user });
}
