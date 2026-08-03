import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';

import { config } from './config/env.ts';
import { authGate } from './middleware/auth.ts';
import { errorHandler, notFound } from './middleware/errorHandler.ts';
import routes from './routes/index.ts';
import { sessionMiddleware } from './session.ts';

const app = express();

/**
 * Behind a proxy this makes req.ip the real client address and lets
 * express-session see that the connection was HTTPS (so `secure` cookies are
 * actually sent). Off by default -- trusting X-Forwarded-For when nothing is
 * stripping it lets any client spoof its own address, which would hand each
 * attacker a private rate-limit bucket. See config.trustProxy.
 */
if (config.trustProxy) {
  app.set('trust proxy', 1);
}

app.use(helmet());

/**
 * Cookie-based sessions need an explicit origin allowlist: a bare `cors()`
 * replies `Access-Control-Allow-Origin: *`, which browsers refuse to combine
 * with credentials, so the session cookie would silently never be sent.
 *
 * An empty CORS_ORIGINS disables cross-origin requests entirely, which is the
 * right default for an API with no browser frontend.
 */
app.use(
  cors({
    origin: config.corsOrigins.length > 0 ? config.corsOrigins : false,
    credentials: true,
  }),
);

app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));
app.use(morgan(config.isProduction ? 'combined' : 'dev', {
  // The test suite runs hundreds of requests; their logs drown the results.
  skip: () => config.isTest,
}));

app.use(sessionMiddleware);

app.get('/', (_req, res) => {
  res.json({ name: 'milliy-guruch-api', status: 'running' });
});

/**
 * ---------------------------------------------------------------------------
 * Authentication by default
 * ---------------------------------------------------------------------------
 *
 * `authGate` is mounted on /api *before* the router it protects. Because
 * Express runs middleware in registration order, every request for any path
 * under /api passes through the gate before routing has even chosen a handler.
 *
 * What that buys:
 *
 *   - Adding a route -- anywhere under /api, in any file, now or in a year --
 *     produces an authenticated route with no action required from whoever
 *     added it. Forgetting to protect a new endpoint is not a mistake that can
 *     be made here, because protection is not something anyone opts into.
 *   - Making a route public requires adding a line to PUBLIC_ROUTES in
 *     src/middleware/auth.ts. That is a single, greppable, exact-match list
 *     with no wildcards, and it sits in the file a reviewer already reads when
 *     auth changes.
 *   - Unmatched paths are gated too, so probing for endpoints without a session
 *     returns 401 rather than a 404 that confirms what does and does not exist.
 *
 * The alternative -- per-router `router.use(requireAuth)` -- fails open: the
 * day someone adds `routes/reports.ts` and forgets the line, the endpoint is
 * public and nothing anywhere reports it. This wiring fails closed instead.
 *
 * The invariant is enforced by tests/authWiring.test.ts, which walks the live
 * route table and asserts that every route not named in PUBLIC_ROUTES answers
 * 401 without a session.
 */
app.use('/api', authGate, routes);

app.use(notFound);
app.use(errorHandler);

export default app;
