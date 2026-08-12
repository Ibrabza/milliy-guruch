import dotenv from 'dotenv';

dotenv.config();

const nodeEnv = process.env.NODE_ENV ?? 'development';
const isProduction = nodeEnv === 'production';
const isTest = nodeEnv === 'test';

/**
 * Twelve hours of *idle* time. Combined with `rolling: true` on the session
 * middleware this is a sliding window: every authenticated request pushes the
 * expiry back, so an active user is never logged out mid-shift, and an
 * abandoned session dies twelve hours after the last request rather than twelve
 * hours after login.
 */
const SESSION_IDLE_TIMEOUT_MS = 12 * 60 * 60 * 1000;

/**
 * The session secret signs the session cookie. Without it an attacker can forge
 * a cookie pointing at any session id, so there is no safe default and no
 * "generate one at boot" fallback -- a random per-boot secret would silently
 * log every user out on every restart and hide the misconfiguration.
 *
 * Development and test get a fixed, obviously-fake value so a fresh clone runs
 * without ceremony. Production refuses to start.
 */
function resolveSessionSecret(): string {
  const secret = process.env.SESSION_SECRET;

  if (secret !== undefined && secret.length > 0) {
    if (isProduction && secret.length < 32) {
      throw new Error('SESSION_SECRET must be at least 32 characters in production.');
    }
    return secret;
  }

  if (isProduction) {
    throw new Error(
      'SESSION_SECRET is required in production. Generate one with:\n' +
        "  node -e \"console.log(require('node:crypto').randomBytes(32).toString('hex'))\"",
    );
  }

  return 'insecure-development-session-secret-do-not-use-in-production';
}

/**
 * Test runs point at a separate database because the integration suite
 * truncates tables between cases. Picking this up from NODE_ENV rather than
 * from a flag means there is no way to run the destructive suite against the
 * development database by forgetting an argument.
 */
function resolveDatabaseUrl(): string | undefined {
  if (isTest) {
    // Falling through to `undefined` is deliberate: the pool then uses the
    // individual PG* settings below, whose `database` already has the `_test`
    // suffix applied. Returning a hardcoded URL here instead would ignore
    // PGUSER/PGHOST and connect somewhere the developer never configured.
    return process.env.TEST_DATABASE_URL;
  }
  return process.env.DATABASE_URL;
}

export const config = {
  port: parseInt(process.env.PORT ?? '3000', 10),
  nodeEnv,
  isProduction,
  isTest,
  databaseUrl: resolveDatabaseUrl(),
  db: {
    host: process.env.PGHOST ?? 'localhost',
    port: parseInt(process.env.PGPORT ?? '5432', 10),
    user: process.env.PGUSER ?? 'postgres',
    password: process.env.PGPASSWORD ?? 'postgres',
    database: isTest
      ? (process.env.PGDATABASE ?? 'milliy_guruch') + '_test'
      : (process.env.PGDATABASE ?? 'milliy_guruch'),
  },
  session: {
    secret: resolveSessionSecret(),
    idleTimeoutMs: SESSION_IDLE_TIMEOUT_MS,
    // Not "connect.sid": the default name advertises the stack to anyone
    // reading response headers.
    cookieName: process.env.SESSION_COOKIE_NAME ?? 'mg.sid',
  },
  /**
   * Behind a reverse proxy Express sees the proxy's IP, not the client's. That
   * breaks two things at once: `secure` cookies are never set (Express thinks
   * the connection is plain HTTP), and the login rate limiter keys every
   * request in the world to a single address -- five bad passwords would lock
   * out the entire company.
   *
   * Defaults to off, because trusting X-Forwarded-For when you are *not* behind
   * a proxy is the mirror-image bug: any client can spoof the header and hand
   * itself a fresh rate-limit bucket per request.
   */
  trustProxy: process.env.TRUST_PROXY === 'true',
  /**
   * Cookie sessions require an explicit origin allowlist -- `cors()` with no
   * arguments sends `Access-Control-Allow-Origin: *`, which browsers refuse to
   * combine with credentials. Empty means "no cross-origin browser clients",
   * which is correct for a server-to-server or same-origin deployment.
   */
  corsOrigins: (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0),
  /**
   * ---------------------------------------------------------------------------
   * Telegram sale notifications
   * ---------------------------------------------------------------------------
   *
   * Both values are secrets and neither has a default. The bot token is a
   * bearer credential for the whole bot -- anyone holding it can read every
   * message the bot can see and post as it -- so it lives in the environment
   * with SESSION_SECRET and the database password, never in the repository.
   *
   * `enabled` is a derived flag rather than a third variable. A separate
   * TELEGRAM_ENABLED would eventually disagree with whether the credentials are
   * actually present, and the failure mode of that disagreement is a server
   * that thinks it is notifying and is not. Configured means enabled.
   *
   * Unconfigured is a supported state, not a broken one: development and the
   * test suite run without credentials and simply do not notify. That is what
   * keeps `npm test` from needing network access, and it is why nothing here
   * throws on a missing value the way resolveSessionSecret does in production.
   */
  telegram: {
    botToken: process.env.TELEGRAM_BOT_TOKEN ?? '',
    chatId: process.env.TELEGRAM_CHAT_ID ?? '',
    get enabled(): boolean {
      // Never under test, whatever the environment says.
      //
      // `dotenv.config()` loads api/.env in every environment including this
      // one, so the moment real credentials were put there the suite started
      // making live calls to Telegram on every sale it records -- slow,
      // dependent on somebody else's uptime, and one correct chat id away from
      // posting dozens of fabricated sales into the company's group chat.
      //
      // Tests that need the transport exercised install a stub with
      // telegram.setSender(), which takes precedence over this flag.
      return !isTest && this.botToken.length > 0 && this.chatId.length > 0;
    },
  },
} as const;
