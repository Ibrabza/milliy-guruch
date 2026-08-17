import { z } from 'zod';

import { booleanQuery } from './common.ts';

/**
 * `?dryRun=true` parses the file, matches every row and reports what would
 * happen, then throws the transaction away.
 *
 * Strict about the two spellings rather than treating presence as true -- with
 * presence semantics `?dryRun=false` would *enable* the dry run, which is the
 * exact opposite of what whoever typed it wanted, and on an endpoint that
 * writes money that is not a mistake worth allowing.
 */
export const clientImportQuery = z.object({
  dryRun: booleanQuery('dryRun'),
});

export type ClientImportQuery = z.infer<typeof clientImportQuery>;
