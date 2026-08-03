import { http } from './http.ts';

/** `GET /api/health` — public, and also verifies the database connection. */

export interface HealthStatus {
  status: 'ok' | 'degraded';
  db: 'connected' | 'disconnected';
}

export const healthService = {
  /**
   * Resolves for both outcomes rather than throwing on the unhealthy one.
   *
   * A degraded server answers `503` with a perfectly good body saying so, and
   * that body is the whole point of asking. Letting the interceptor turn it
   * into an `ApiError` would discard the answer and report only that something
   * went wrong, so `validateStatus` accepts 503 here — and only here.
   */
  async check(): Promise<HealthStatus> {
    const response = await http.get<HealthStatus>('/health', {
      validateStatus: (status) => status === 200 || status === 503,
    });
    return response.data;
  },
};
