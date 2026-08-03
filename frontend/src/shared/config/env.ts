/**
 * Environment configuration, read once and validated here.
 *
 * Every `import.meta.env` access in the app goes through this module, so the
 * variable names exist in exactly one place and a missing or malformed value
 * surfaces as a sensible default rather than as `undefined` reaching axios.
 *
 * Nothing secret belongs in a `VITE_` variable: Vite inlines them into the
 * bundle at build time, where anyone can read them.
 */

function readNumber(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const env = {
  /**
   * Defaults to the relative `/api`, which the dev proxy in vite.config.ts
   * forwards to the Express server. Keeping the browser on one origin means no
   * CORS preflight and a first-party session cookie.
   */
  apiBaseUrl: import.meta.env.VITE_API_BASE_URL?.trim() || '/api',
  apiTimeoutMs: readNumber(import.meta.env.VITE_API_TIMEOUT_MS, 15_000),
} as const;
