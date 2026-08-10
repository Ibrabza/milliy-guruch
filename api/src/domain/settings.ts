/**
 * Business-wide settings.
 *
 * One row in `app_settings`, always present (see the migration for why it is
 * pinned rather than created on demand). Everything here is a policy choice
 * somebody made, not a record of something that happened — which is what
 * separates this from every other table in the schema, and why editing it is
 * not the same act as editing a sale.
 */

/** As every endpoint returns it. Money is a number, as elsewhere on the counter. */
export interface AppSettings {
  /**
   * Debt above which a client is highlighted and sorted to the top of the
   * clients list. `0` means the feature is off.
   *
   * Compared strictly: the cutline is the largest debt still considered
   * normal, so a client is flagged once they are past it.
   */
  clientLoanCutline: number;
  /**
   * ISO 8601 UTC. Never null — it starts as the moment the settings row was
   * created by its migration, and moves on every change after that.
   */
  updatedAt: string;
  /** The user who last changed a setting. Null while none ever has. */
  updatedBy: string | null;
}
