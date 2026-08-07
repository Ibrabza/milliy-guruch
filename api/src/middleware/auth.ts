import type { Request, RequestHandler } from 'express';

import { hasRootPermission, type PublicUser, type Role } from '../domain/user.ts';
import { forbidden, unauthorized } from '../errors.ts';
import { destroySession } from '../session.ts';
import { findActiveUserById } from '../services/userService.ts';
import { wrap } from './asyncHandler.ts';

/**
 * ---------------------------------------------------------------------------
 * The allowlist
 * ---------------------------------------------------------------------------
 *
 * Every route under /api requires a session. These are the exceptions, and this
 * list is the only way to become one.
 *
 * The entries are exact `METHOD /full/path` strings -- no prefixes, no
 * wildcards, no path parameters. That is a deliberate limitation: a pattern
 * like `/api/auth/*` would silently exempt any future route added under
 * /api/auth, which is precisely the accident this design exists to prevent.
 * A new public route costs one line here, in a file whose diff anybody
 * reviewing auth will read.
 */
export const PUBLIC_ROUTES: ReadonlySet<string> = new Set([
  // The only way to obtain a session, so it cannot require one.
  'POST /api/auth/login',
  // Load balancers and uptime checks cannot log in.
  'GET /api/health',
]);

/** Trailing slashes are equivalent in Express routing; normalise before lookup. */
function routeKey(method: string, path: string): string {
  const normalised = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  return `${method} ${normalised}`;
}

/**
 * ---------------------------------------------------------------------------
 * Authentication
 * ---------------------------------------------------------------------------
 *
 * Resolves the session to a live user, or fails.
 *
 * The database read on every request is the point, not an oversight. The
 * session stores nothing but a user id, so role and active status are whatever
 * the users table says *now*. That is what makes "deactivate a user and their
 * access stops" true on the next request rather than up to twelve hours later,
 * and it is the reason this system uses sessions instead of JWTs.
 *
 * The cost is one primary-key lookup on a table with tens of rows, which is
 * noise next to the query the request is actually here to run.
 */
export const requireAuth: RequestHandler = wrap(async (req, _res, next) => {
  const userId = req.session?.userId;

  if (userId === undefined) {
    return next(unauthorized());
  }

  const user = await findActiveUserById(userId);

  if (user === null) {
    // The account was deactivated (or deleted outright) while this session was
    // alive. Drop the session rather than leaving a cookie that will fail on
    // every future request.
    await destroySession(req.session);
    return next(unauthorized('Session is no longer valid'));
  }

  req.user = user;
  next();
});

/**
 * Narrow `req.user` from "optional" to "present" for handlers running behind
 * the gate.
 *
 * The type has to be optional -- middleware ordering is not something the
 * compiler can verify -- but every handler under /api genuinely has a user, and
 * without this each one would need its own non-null assertion. One throwing
 * accessor is better than thirty `!`s that would all have to be re-audited if
 * the wiring ever changed.
 */
export function currentUser(req: Request<any, any, any, any>): PublicUser {
  if (req.user === undefined) {
    throw unauthorized();
  }
  return req.user;
}

/**
 * ---------------------------------------------------------------------------
 * Authorisation
 * ---------------------------------------------------------------------------
 *
 * Must be mounted behind requireAuth, which is guaranteed for anything under
 * /api by the gate below. The `req.user === undefined` branch is therefore
 * unreachable in the current wiring -- it is a 401 rather than a crash so that
 * a future refactor that mounts this somewhere unprotected fails closed.
 *
 * The `any` type parameters are load-bearing: Express requires every handler on
 * a route to agree on <P, ResBody, ReqBody, ReqQuery>, and this guard reads none
 * of them. Fixing them to the defaults would force the typed controller sharing
 * the route back to `any` -- exactly the safety this trades away here, but on
 * the handler that actually touches user input.
 */
export function requireRole(...allowed: Role[]): RequestHandler<any, any, any, any> {
  return (req, _res, next) => {
    if (req.user === undefined) {
      return next(unauthorized());
    }

    if (!allowed.includes(req.user.role)) {
      return next(forbidden(`This action requires one of: ${allowed.join(', ')}`));
    }

    next();
  };
}

/**
 * The gate on rewriting history.
 *
 * `requireRole('root_admin')` answers "may this person administer the system".
 * This answers the narrower question "may this person change or remove a record
 * that has already been posted" -- editing a sale, deleting a delivery,
 * retiring a client that documents point at. See
 * migrations/0016_root_permission.sql for why the two are separate.
 *
 * Mounted on every PATCH and DELETE that touches an existing record. Creating
 * things stays with root_admin, and the counter's own postings (a sale, a
 * delivery, a payment) stay open to accountants -- an accountant who could not
 * record the day's work could not do the job.
 *
 * The same `any` type parameters as requireRole, for the same reason.
 */
export const requireRoot: RequestHandler<any, any, any, any> = (req, _res, next) => {
  if (req.user === undefined) {
    return next(unauthorized());
  }

  if (!hasRootPermission(req.user)) {
    return next(
      forbidden('This action requires the root permission (изменение и удаление записей)'),
    );
  }

  next();
};

/**
 * ---------------------------------------------------------------------------
 * The gate: authentication by default
 * ---------------------------------------------------------------------------
 *
 * Mounted at /api *before* any feature router (see src/app.ts), so it runs
 * before routing has picked a handler. Consequences:
 *
 *   - A new route file, or a new route in an existing file, is authenticated
 *     from the moment it is added. The author does nothing, and cannot forget
 *     to do anything.
 *   - Opting out requires editing PUBLIC_ROUTES above. There is no decorator,
 *     no `{ public: true }` flag next to the route, nothing local to the route
 *     that can quietly turn auth off.
 *   - It applies to paths that do not resolve to a route at all, so an
 *     unauthenticated request for a mistyped URL gets 401 rather than a 404
 *     that confirms which endpoints exist.
 */
export const authGate: RequestHandler = (req, res, next) => {
  // Inside `app.use('/api', ...)`, req.path is relative to the mount point, so
  // baseUrl + path reconstructs the full path. Using req.originalUrl would drag
  // the query string in.
  if (PUBLIC_ROUTES.has(routeKey(req.method, req.baseUrl + req.path))) {
    return next();
  }

  return requireAuth(req, res, next);
};
