/**
 * Errors that carry an intended HTTP status.
 *
 * Anything thrown that is *not* an HttpError is treated as a bug by the error
 * handler: logged in full, reported to the client as a bare 500. That split is
 * what stops an unexpected database error message from being echoed back to a
 * caller.
 */
export class HttpError extends Error {
  readonly status: number;
  /** Machine-readable discriminator for clients. */
  readonly code: string;
  /**
   * The single request field this error is about, when there is exactly one.
   *
   * This is what turns "409 Conflict" into something a form can act on: the
   * client highlights `sku` rather than showing a banner and making the user
   * guess which of eleven inputs collided.
   */
  readonly field: string | undefined;
  /** Structured payload for errors that name more than one field at a time. */
  readonly details: unknown;

  constructor(
    status: number,
    message: string,
    options: { code: string; field?: string; details?: unknown },
  ) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = options.code;
    this.field = options.field;
    this.details = options.details;
  }
}

export const badRequest = (message: string, details?: unknown): HttpError =>
  new HttpError(400, message, { code: 'bad_request', details });

export const unauthorized = (message = 'Authentication required'): HttpError =>
  new HttpError(401, message, { code: 'unauthorized' });

export const forbidden = (message = 'Insufficient permissions'): HttpError =>
  new HttpError(403, message, { code: 'forbidden' });

export const notFound = (message = 'Not found'): HttpError =>
  new HttpError(404, message, { code: 'not_found' });

export const conflict = (message: string, field?: string): HttpError =>
  new HttpError(409, message, { code: 'conflict', ...(field !== undefined && { field }) });

/**
 * A delete refused because the row is referenced by a document.
 *
 * Distinct from a plain `conflict` so clients can tell "that code is taken"
 * apart from "this warehouse has stock movements against it" -- the first is
 * fixed by choosing another value, the second by not deleting at all.
 */
export const referenced = (message: string): HttpError =>
  new HttpError(409, message, { code: 'referenced' });

/**
 * A body field points at a row that does not exist -- `category_id: "999"`.
 *
 * 400 rather than 404, because the thing that was not found is named by the
 * payload rather than by the URL. A 404 on `PATCH /api/products/7` would say
 * that product 7 is gone, which is a different and far more alarming claim.
 */
export const unknownReference = (message: string, field: string): HttpError =>
  new HttpError(400, message, { code: 'unknown_reference', field });
