import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ParamsDictionary, Query } from 'express-serve-static-core';

/**
 * Express 4 does not catch rejections from async handlers -- a throw inside one
 * becomes an unhandled rejection and the request hangs until the client times
 * out, with no error-handler involvement and no response.
 *
 * Every async handler and async middleware in this codebase is wrapped in this.
 * (Express 5 makes it unnecessary; when this project upgrades, `wrap` can be
 * deleted and the call sites unwrapped in one pass.)
 *
 * The generics are pass-through rather than decoration. Express requires every
 * handler registered on one route to agree on <P, ResBody, ReqBody, ReqQuery>,
 * so a wrapper that hard-coded the defaults would force each controller's
 * narrowed request type back to `any` and silently discard the typing that
 * makes `req.body` safe to read.
 */
export function wrap<
  P = ParamsDictionary,
  ResBody = unknown,
  ReqBody = unknown,
  ReqQuery = Query,
>(
  handler: (
    req: Request<P, ResBody, ReqBody, ReqQuery>,
    res: Response<ResBody>,
    next: NextFunction,
  ) => Promise<unknown>,
): RequestHandler<P, ResBody, ReqBody, ReqQuery> {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}
