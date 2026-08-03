-- 0013_auth.sql
-- Authentication: login bookkeeping on users, plus the session store table.
--
-- Sessions live in Postgres rather than in a JWT because a root_admin must be
-- able to revoke somebody's access *now*. A signed token stays valid until it
-- expires no matter what the database says; a session row can be deleted.

-- ---------------------------------------------------------------------------
-- users
-- ---------------------------------------------------------------------------

-- Purely informational: "when did this account last authenticate". Nullable
-- because an account that has never logged in has no answer, and 0002 already
-- may have created rows.
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at timestamptz;

COMMENT ON COLUMN users.last_login_at IS
    'Timestamp of the last successful login. NULL means the account has never been used.';

-- password_hash stays NULLABLE on purpose. Rows created by the pre-auth
-- bootstrap endpoint have no hash, and NULL must mean "cannot authenticate"
-- rather than "authenticates with anything". The application treats NULL as a
-- guaranteed login failure (see src/services/authService.ts), and still burns a
-- dummy argon2 verify on that path so the response time does not leak which
-- accounts are usable.
COMMENT ON COLUMN users.password_hash IS
    'argon2id hash. NULL means the account has no password set and can never log in.';

-- ---------------------------------------------------------------------------
-- session
-- ---------------------------------------------------------------------------
--
-- This is connect-pg-simple's table, declared here by hand instead of letting
-- the library create it on boot (createTableIfMissing). Schema belongs in the
-- migration history like every other table, and the library's auto-create runs
-- outside the checksum tracking in src/db/migrate.ts.
--
-- Column types and the primary key are fixed by connect-pg-simple; do not
-- "improve" them. sess is json (not jsonb) because that is what the library
-- writes.

CREATE TABLE IF NOT EXISTS session (
    sid    varchar      NOT NULL COLLATE "default",
    sess   json         NOT NULL,
    expire timestamp(6) NOT NULL,

    CONSTRAINT session_pkey PRIMARY KEY (sid) NOT DEFERRABLE INITIALLY IMMEDIATE
);

-- Used by the store's own reaper to prune expired rows.
CREATE INDEX IF NOT EXISTS idx_session_expire ON session (expire);

-- Used by "log this user out everywhere", which runs on deactivation, on a role
-- change and on an admin password reset. Without this index that DELETE is a
-- sequential scan over every live session.
--
-- The expression must match the query in src/services/sessionStore.ts exactly
-- (sess ->> 'userId') or the planner will ignore the index.
CREATE INDEX IF NOT EXISTS idx_session_user_id ON session ((sess ->> 'userId'));

COMMENT ON TABLE session IS
    'express-session records, managed by connect-pg-simple. Deleting a row logs that session out immediately.';
