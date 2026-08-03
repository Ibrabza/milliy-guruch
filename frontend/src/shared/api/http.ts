import axios from 'axios';
import type { AxiosError, AxiosInstance } from 'axios';

import { env } from '../config/env.ts';

/**
 * The API's error envelope, identical on every route:
 *
 *   { "error": { "code": "conflict", "message": "…", "field": "sku" } }
 *
 * `code` is the stable thing to branch on — messages are written for people and
 * get reworded. `field` names the one input at fault when there is exactly one;
 * `details` carries several.
 */
export interface ApiErrorBody {
  code: string;
  message: string;
  field?: string;
  details?: unknown;
}

/**
 * What every failed request throws, whatever went wrong.
 *
 * Callers get one thing to catch: a transport failure, a timeout and a 409 all
 * arrive as an `ApiError` with a usable `code` and a message worth showing.
 */
export class ApiError extends Error {
  /** HTTP status, or 0 when the request never reached the server. */
  readonly status: number;
  readonly code: string;
  readonly field: string | undefined;
  readonly details: unknown;

  constructor(status: number, body: ApiErrorBody) {
    super(body.message);
    this.name = 'ApiError';
    this.status = status;
    this.code = body.code;
    this.field = body.field;
    this.details = body.details;
  }

  /** The session is gone or was never established. */
  get isUnauthorized(): boolean {
    return this.status === 401;
  }

  /** The request never got an answer: server down, DNS, timeout, offline. */
  get isNetworkError(): boolean {
    return this.status === 0;
  }
}

function isApiErrorBody(value: unknown): value is ApiErrorBody {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.code === 'string' && typeof candidate.message === 'string';
}

/** Turns anything axios rejects with into an `ApiError`. */
function toApiError(error: AxiosError<{ error?: unknown }>): ApiError {
  const response = error.response;

  if (response && isApiErrorBody(response.data?.error)) {
    return new ApiError(response.status, response.data.error);
  }

  // A response the envelope does not cover — a proxy's HTML 502, say. Report
  // the status honestly rather than inventing a code the API never sent.
  if (response) {
    return new ApiError(response.status, {
      code: 'unexpected_response',
      message: `Сервер вернул ${response.status}`,
    });
  }

  if (error.code === 'ECONNABORTED') {
    return new ApiError(0, {
      code: 'timeout',
      message: 'Превышено время ожидания ответа сервера',
    });
  }

  return new ApiError(0, {
    code: 'network_error',
    message: 'Не удалось связаться с сервером',
  });
}

export const http: AxiosInstance = axios.create({
  baseURL: env.apiBaseUrl,
  timeout: env.apiTimeoutMs,
  /**
   * Required, not optional. Auth here is a session cookie rather than a bearer
   * token, and axios omits cookies on cross-origin requests unless told
   * otherwise — without this every call would arrive unauthenticated.
   */
  withCredentials: true,
  headers: { 'Content-Type': 'application/json' },
});

/**
 * One rejection type for the whole app. Components and stores catch `ApiError`
 * and never have to know axios was involved.
 */
http.interceptors.response.use(
  (response) => response,
  (error: AxiosError<{ error?: unknown }>) => Promise.reject(toApiError(error)),
);
