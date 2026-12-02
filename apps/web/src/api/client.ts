import { ApiError } from './error';

export interface RequestOptions extends Omit<RequestInit, 'body' | 'method'> {
  params?: Record<string, unknown> | URLSearchParams;
  token?: string | null;
  baseUrl?: string;
}

let customBaseUrl: string | null = null;
let customAuthBaseUrl: string | null = null;
let inMemoryToken: string | null = null;

export function setBaseUrl(url: string | null): void {
  customBaseUrl = url;
}

export function setAuthBaseUrl(url: string | null): void {
  customAuthBaseUrl = url;
}

export const AUTH_SESSION_STORAGE_KEY = 'fmat_restaurant_auth_session';
const GATEWAY_DEFAULT_BASE_URL = 'http://localhost:8000/api/v1/floor';
const GATEWAY_DEFAULT_AUTH_BASE_URL = 'http://localhost:8000/api/v1';

let federatedToken: string | null = null;

export function setFederatedToken(token: string | null | undefined): void {
  federatedToken = typeof token === 'string' && token.trim() ? token.trim() : null;
}

export function readRawShellSession(): Record<string, unknown> | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const raw = window.localStorage?.getItem(AUTH_SESSION_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export interface DevTokenEnv {
  readonly DEV?: boolean;
  readonly MODE?: string;
  readonly VITE_DEV_AUTH_TOKEN?: string;
}

/**
 * HALL-02 / RNF-007: `VITE_DEV_AUTH_TOKEN` solo existe en desarrollo local (`import.meta.env.DEV`).
 * En builds de producción Vite reemplaza `import.meta.env.DEV` por `false` y elimina la rama del bundle.
 */
export function resolveDevFallbackToken(env: DevTokenEnv): string | null {
  if (env.DEV !== true || env.MODE === 'test') {
    return null;
  }
  const token = env.VITE_DEV_AUTH_TOKEN;
  return typeof token === 'string' && token.trim() ? token.trim() : null;
}

function getDevFallbackToken(): string | null {
  if (!import.meta.env.DEV) {
    return null;
  }
  return resolveDevFallbackToken({
    DEV: import.meta.env.DEV,
    MODE: import.meta.env.MODE,
    VITE_DEV_AUTH_TOKEN: import.meta.env.VITE_DEV_AUTH_TOKEN,
  });
}

function resolveGatewayOrigin(
  loc: Pick<Location, 'protocol' | 'hostname'> | undefined = typeof window !== 'undefined'
    ? window.location
    : undefined,
): string | null {
  if (loc?.hostname) {
    const protocolo =
      loc.protocol === 'https:' || loc.protocol === 'http:' ? loc.protocol : 'http:';
    return `${protocolo}//${loc.hostname}:8000`;
  }
  return null;
}

export function resolveGatewayBaseUrl(loc?: Pick<Location, 'protocol' | 'hostname'>): string {
  const origin = resolveGatewayOrigin(loc);
  return origin ? `${origin}/api/v1/floor` : GATEWAY_DEFAULT_BASE_URL;
}

export function resolveGatewayAuthBaseUrl(loc?: Pick<Location, 'protocol' | 'hostname'>): string {
  const origin = resolveGatewayOrigin(loc);
  return origin ? `${origin}/api/v1` : GATEWAY_DEFAULT_AUTH_BASE_URL;
}

function deriveAuthBaseFromFloorUrl(floorUrl: string): string | null {
  const cleaned = stripTrailingSlashes(floorUrl);
  if (cleaned.endsWith('/api/v1/floor')) {
    return cleaned.slice(0, -'/floor'.length);
  }
  return null;
}

export function getBaseUrl(): string {
  if (customBaseUrl !== null) {
    return customBaseUrl;
  }
  if (import.meta.env.VITE_API_BASE_URL) {
    return import.meta.env.VITE_API_BASE_URL;
  }
  if (import.meta.env.MODE === 'test' || import.meta.env.VITE_USE_MOCKS === 'true') {
    return '/sala';
  }
  return resolveGatewayBaseUrl();
}

export function getAuthBaseUrl(): string {
  if (customAuthBaseUrl !== null) {
    return customAuthBaseUrl;
  }
  if (import.meta.env.VITE_AUTH_API_BASE_URL) {
    return import.meta.env.VITE_AUTH_API_BASE_URL;
  }
  if (import.meta.env.VITE_API_BASE_URL) {
    const derived = deriveAuthBaseFromFloorUrl(import.meta.env.VITE_API_BASE_URL);
    if (derived) {
      return derived;
    }
  }
  if (import.meta.env.MODE === 'test' || import.meta.env.VITE_USE_MOCKS === 'true') {
    return '/api/v1';
  }
  return resolveGatewayAuthBaseUrl();
}

export function getSessionToken(): string | null {
  if (inMemoryToken !== null) {
    return inMemoryToken;
  }
  if (federatedToken !== null) {
    return federatedToken;
  }
  if (typeof window !== 'undefined') {
    try {
      const sessionToken =
        window.sessionStorage?.getItem('auth_token') || window.sessionStorage?.getItem('token');
      if (sessionToken) {
        return sessionToken;
      }

      const rawSession = readRawShellSession();
      const shellToken =
        rawSession && typeof rawSession.accessToken === 'string'
          ? rawSession.accessToken.trim()
          : '';
      if (shellToken) {
        return shellToken;
      }

      const legacyLocalToken =
        window.localStorage?.getItem('auth_token') || window.localStorage?.getItem('token');
      if (legacyLocalToken) {
        return legacyLocalToken;
      }
    } catch {
      return getDevFallbackToken();
    }
  }
  return getDevFallbackToken();
}

export function setSessionToken(token: string | null): void {
  inMemoryToken = token;
  if (typeof window !== 'undefined') {
    try {
      if (token) {
        window.sessionStorage?.setItem('auth_token', token);
      } else {
        window.sessionStorage?.removeItem('auth_token');
        window.sessionStorage?.removeItem('token');
      }
    } catch {
      // Ignore storage errors in restricted contexts
    }
  }
}

export function generateCorrelationId(): string {
  if (typeof crypto !== 'undefined') {
    if (typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    if (typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
  }
  return '00000000-0000-4000-8000-000000000000';
}

function stripTrailingSlashes(str: string): string {
  let result = str;
  while (result.endsWith('/')) {
    result = result.slice(0, -1);
  }
  return result;
}

function resolveFullPath(path: string, base: string): string {
  if (path.startsWith('http://') || path.startsWith('https://')) {
    return path;
  }
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  if (base.endsWith('/sala') && cleanPath.startsWith('/sala')) {
    return `${base}${cleanPath.slice('/sala'.length)}`;
  }
  if (cleanPath.startsWith(base)) {
    return cleanPath;
  }
  return `${base}${cleanPath}`;
}

function appendQueryParams(
  url: string,
  params?: Record<string, unknown> | URLSearchParams,
): string {
  if (!params) {
    return url;
  }
  const searchParams = new URLSearchParams();
  if (params instanceof URLSearchParams) {
    params.forEach((value, key) => {
      searchParams.append(key, value);
    });
  } else {
    for (const [key, value] of Object.entries(params)) {
      if (
        (typeof value === 'string' && value.length > 0) ||
        typeof value === 'number' ||
        typeof value === 'boolean'
      ) {
        searchParams.append(key, String(value));
      }
    }
  }
  const queryString = searchParams.toString();
  if (!queryString) {
    return url;
  }
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}${queryString}`;
}

function buildUrlWithBase(
  path: string,
  baseUrl: string,
  params?: Record<string, unknown> | URLSearchParams,
): string {
  const base = stripTrailingSlashes(baseUrl);
  const fullPath = resolveFullPath(path, base);
  return appendQueryParams(fullPath, params);
}

export function buildUrl(path: string, params?: Record<string, unknown> | URLSearchParams): string {
  return buildUrlWithBase(path, getBaseUrl(), params);
}

export function buildAuthUrl(
  path: string,
  params?: Record<string, unknown> | URLSearchParams,
): string {
  return buildUrlWithBase(path, getAuthBaseUrl(), params);
}

function createRequestHeaders(options: RequestOptions, hasBody: boolean): Headers {
  const headers = new Headers(options.headers);
  if (!headers.has('x-correlation-id')) {
    headers.set('x-correlation-id', generateCorrelationId());
  }
  const token = options.token ?? getSessionToken();
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (hasBody && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return headers;
}

function serializeBody(body: unknown): string | undefined {
  if (body === undefined) {
    return undefined;
  }
  if (typeof body === 'string') {
    return body;
  }
  return JSON.stringify(body);
}

function parseErrorResponse(response: Response, rawText: string): ApiError {
  let errorData: {
    statusCode?: number;
    code?: string;
    message?: string;
    details?: unknown;
  } = {};

  if (rawText) {
    try {
      errorData = JSON.parse(rawText);
    } catch {
      // Non-JSON error payload
    }
  }

  const statusCode =
    typeof errorData.statusCode === 'number' ? errorData.statusCode : response.status;
  const code =
    typeof errorData.code === 'string' && errorData.code.length > 0
      ? errorData.code
      : `HTTP_${response.status}`;
  const message =
    typeof errorData.message === 'string' && errorData.message.length > 0
      ? errorData.message
      : response.statusText || `Petición fallida con estado ${response.status}`;

  return new ApiError(statusCode, code, message, errorData.details);
}

async function parseSuccessResponse<T>(response: Response): Promise<T> {
  if (response.status === 204 || response.headers.get('content-length') === '0') {
    return undefined as T;
  }
  const text = await response.text();
  if (!text?.trim()) {
    return undefined as T;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as unknown as T;
  }
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  options: RequestOptions = {},
): Promise<T> {
  const { params, token: _token, headers: _headers, baseUrl, ...fetchInit } = options;
  const url = buildUrlWithBase(path, baseUrl ?? getBaseUrl(), params);
  const headers = createRequestHeaders(options, body !== undefined);
  const serializedBody = serializeBody(body);

  const response = await fetch(url, {
    ...fetchInit,
    method,
    headers,
    body: serializedBody,
  });

  if (!response.ok) {
    const rawText = await response.text().catch(() => '');
    throw parseErrorResponse(response, rawText);
  }

  return parseSuccessResponse<T>(response);
}

export const apiClient = {
  get<T>(path: string, options?: RequestOptions): Promise<T> {
    return request<T>('GET', path, undefined, options);
  },
  post<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return request<T>('POST', path, body, options);
  },
  patch<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return request<T>('PATCH', path, body, options);
  },
  put<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return request<T>('PUT', path, body, options);
  },
  delete<T>(path: string, options?: RequestOptions): Promise<T> {
    return request<T>('DELETE', path, undefined, options);
  },
};
