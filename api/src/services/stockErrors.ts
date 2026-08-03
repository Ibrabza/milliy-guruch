/**
 * Typed failures from the stock service.
 *
 * These are deliberately *not* HttpError subclasses. The stock service has no
 * HTTP layer and should not acquire one by the back door -- it is called from
 * document-posting code, from the transfer workflow, and eventually from a CLI
 * or an importer, none of which have a status code to return. Whatever maps
 * these to responses gets to decide that 409 is right for insufficient stock
 * and 404 for an unknown product.
 *
 * Quantities are carried as exact decimal *strings*, never numbers. The whole
 * service refuses to put a quantity through a JS float, and an error payload is
 * no exception -- `available: 0.1` after a parseFloat would be a lie told at the
 * exact moment somebody is trying to work out why their shipment failed.
 */

export abstract class StockError extends Error {
  constructor(message: string) {
    super(message);
    // Names the error after the concrete subclass rather than "Error", so a
    // stack trace or a log line says InsufficientStockError without the
    // handler having to reconstruct it. `instanceof` works without help here:
    // the prototype-chain repair these classes usually carry is only needed
    // when compiling down to ES5, and this project targets ES2023.
    this.name = new.target.name;
  }
}

/**
 * Not enough free stock to satisfy an outbound movement.
 *
 * `available` is availability *after* any reservation this operation was
 * entitled to consume, so it is the number the caller actually had to spend --
 * not the raw balance, and not availability as it stood before the call.
 */
export class InsufficientStockError extends StockError {
  readonly productId: string;
  readonly warehouseId: string;
  readonly requested: string;
  readonly available: string;

  constructor(args: {
    productId: string;
    warehouseId: string;
    requested: string;
    available: string;
  }) {
    super(
      `Insufficient stock for product ${args.productId} in warehouse ${args.warehouseId}: ` +
        `requested ${args.requested}, available ${args.available}`,
    );
    this.productId = args.productId;
    this.warehouseId = args.warehouseId;
    this.requested = args.requested;
    this.available = args.available;
  }
}

export class UnknownProductError extends StockError {
  readonly productId: string;

  constructor(productId: string, reason: 'missing' | 'deleted' = 'missing') {
    super(
      reason === 'deleted'
        ? `Product ${productId} has been deleted and cannot take part in stock movements`
        : `Product ${productId} does not exist`,
    );
    this.productId = productId;
  }
}

export class UnknownWarehouseError extends StockError {
  readonly warehouseId: string;

  constructor(warehouseId: string) {
    super(`Warehouse ${warehouseId} does not exist`);
    this.warehouseId = warehouseId;
  }
}

/**
 * A quantity that is zero, negative, or not a finite decimal at all.
 *
 * Zero is included on purpose: `stock_movements` has
 * CHECK (quantity <> 0), so a zero-quantity line would abort the transaction at
 * the database with a constraint name instead of a sentence. Rejecting it here
 * turns that into a typed error naming the offending product.
 */
export class InvalidQuantityError extends StockError {
  readonly productId: string | undefined;
  readonly quantity: string;

  constructor(quantity: string, productId?: string) {
    super(
      productId === undefined
        ? `Invalid quantity ${quantity}: must be a positive decimal`
        : `Invalid quantity ${quantity} for product ${productId}: must be a positive decimal`,
    );
    this.quantity = quantity;
    this.productId = productId;
  }
}

/**
 * The same product appears more than once in one `items` array.
 *
 * Summing them would be the friendly thing to do and is exactly wrong: two
 * lines for the same SKU is nearly always a caller bug (a bad join, a
 * double-submitted form), and silently adding them turns a visible error into a
 * wrong number in the ledger that nobody notices for a month.
 */
export class DuplicateProductError extends StockError {
  readonly productId: string;

  constructor(productId: string) {
    super(`Product ${productId} appears more than once in the same operation`);
    this.productId = productId;
  }
}

/**
 * The (ref_type, ref_id) document does not exist, or contradicts the operation
 * -- a write-off naming a different warehouse than the write_offs row, a
 * transfer whose endpoints do not match, a shipment for another order.
 *
 * The database enforces most of this in stock_movements_validate_ref (0011).
 * Checking it here first means the caller gets a typed error naming the
 * document instead of a raised exception from a PL/pgSQL trigger.
 */
export class InvalidDocumentReferenceError extends StockError {
  readonly refType: string;
  readonly refId: string;

  constructor(refType: string, refId: string, detail: string) {
    super(`Invalid ${refType} reference ${refId}: ${detail}`);
    this.refType = refType;
    this.refId = refId;
  }
}
