/// <reference types="vite/client" />

/**
 * The app's own environment variables. Declaring them here is what makes
 * `import.meta.env.VITE_API_BASE_URL` a checked `string` rather than `any`, so
 * a typo in the name is a compile error instead of a runtime `undefined`.
 */
interface ImportMetaEnv {
  /** Base URL of the API, including its `/api` mount point. */
  readonly VITE_API_BASE_URL?: string;
  /** Request timeout in milliseconds. */
  readonly VITE_API_TIMEOUT_MS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
