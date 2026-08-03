import type { RequestHandler } from 'express';
import type { ParamsDictionary, Query } from 'express-serve-static-core';
import type { ZodType } from 'zod';

import { badRequest } from '../errors.ts';

interface ValidationTargets {
  body?: ZodType;
  params?: ZodType;
  query?: ZodType;
}

interface FieldError {
  field: string;
  message: string;
}

function formatIssues(error: { issues: readonly { path: PropertyKey[]; message: string }[] }): FieldError[] {
  return error.issues.map((issue) => ({
    field: issue.path.map(String).join('.') || '(root)',
    message: issue.message,
  }));
}

/**
 * Parse and *replace* the request's input with the schema's output.
 *
 * Replacing matters as much as checking: the schemas coerce and normalise
 * (emails are trimmed and lowercased, `include_inactive` becomes a real
 * boolean), and handlers downstream must see the normalised value. Validating
 * without substituting would leave every caller to redo the normalisation, and
 * eventually one of them would forget.
 *
 * Unknown keys are stripped by zod's default object behaviour, so a client
 * cannot smuggle `role: "root_admin"` into a payload that has no business
 * carrying it.
 *
 * Generic purely to pass Express's per-route type parameters through -- see the
 * note on `wrap` in ./asyncHandler.ts. This middleware reads the request
 * generically and does not depend on them.
 */
export function validate<
  P = ParamsDictionary,
  ResBody = unknown,
  ReqBody = unknown,
  ReqQuery = Query,
>(targets: ValidationTargets): RequestHandler<P, ResBody, ReqBody, ReqQuery> {
  return (req, _res, next) => {
    const errors: FieldError[] = [];

    for (const key of ['body', 'params', 'query'] as const) {
      const schema = targets[key];
      if (schema === undefined) continue;

      const result = schema.safeParse(req[key]);

      if (!result.success) {
        errors.push(...formatIssues(result.error));
        continue;
      }

      // req.query is exposed through a getter-only property on Express 4's
      // request prototype, so a plain assignment throws in strict mode (which
      // every ES module is). defineProperty installs an own property that
      // shadows the getter. Applied uniformly to all three for consistency.
      Object.defineProperty(req, key, {
        value: result.data,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }

    if (errors.length > 0) {
      return next(badRequest('Validation failed', errors));
    }

    next();
  };
}
