import type { ErrorRequestHandler, RequestHandler } from 'express';

import { HttpError } from '../errors.ts';
import { config } from '../config/env.ts';

/**
 * ---------------------------------------------------------------------------
 * The error envelope
 * ---------------------------------------------------------------------------
 *
 * Every failure this API produces, from any route, looks like:
 *
 *   { "error": { "code": "conflict", "message": "...", "field": "sku" } }
 *
 * `code` is the stable thing clients branch on -- messages are written for
 * humans and get reworded. `field` is present when the error is about exactly
 * one request field, and `details` when it is about several (a validation
 * failure naming four bad inputs cannot collapse into one `field`).
 *
 * One shape, no exceptions: a client that can parse an error from /api/products
 * can parse one from /api/auth/login without a second code path.
 */

/**
 * 404 handler for unmatched routes.
 */
export const notFound: RequestHandler = (req, res) => {
  res.status(404).json({
    error: { code: 'not_found', message: 'Not Found', path: req.originalUrl },
  });
};

/**
 * Centralized error handling. Must take 4 args for Express to recognise it.
 *
 * The split is between errors this application raised on purpose (HttpError,
 * which carries a status and a message written for a client to read) and
 * everything else, which is a bug. Bugs are logged in full and reported as a
 * bare 500: a raw error message can carry a query fragment, a file path, or a
 * constraint name, and none of that belongs in a response body.
 */
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({
      error: {
        code: err.code,
        message: err.message,
        ...(err.field !== undefined && { field: err.field }),
        ...(err.details !== undefined && { details: err.details }),
      },
    });
    return;
  }

  console.error(err);

  res.status(500).json({
    error: {
      code: 'internal_error',
      message: 'Internal Server Error',
      // Never in production: see above.
      ...(config.isProduction
        ? {}
        : { detail: err instanceof Error ? err.message : String(err) }),
    },
  });
};
