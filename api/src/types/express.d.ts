import 'express-session';
import type { PublicUser } from '../domain/user.ts';

declare module 'express-session' {
  interface SessionData {
    /**
     * The *only* thing the session stores about the user.
     *
     * Deliberately not the role or the active flag: a copy of those in the
     * session cookie's server-side record would go stale the moment a
     * root_admin changed them, and the whole reason for sessions-over-JWT here
     * is that a change takes effect on the next request. requireAuth re-reads
     * the row every time instead.
     *
     * String rather than number because ids are bigint (see src/db/pool.ts).
     */
    userId?: string;
  }
}

declare global {
  namespace Express {
    interface Request {
      /**
       * Set by requireAuth after it revalidates the session against the
       * database. Optional on the type because middleware ordering cannot be
       * proven to the compiler; handlers behind requireAuth can rely on it.
       */
      user?: PublicUser;
    }
  }
}
