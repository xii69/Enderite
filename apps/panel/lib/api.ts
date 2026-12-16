import type { ApiError } from '@enderite/shared';
import { tr } from '@/lib/i18n';

export class ApiRequestError extends Error {
  constructor(readonly status: number, message: string, readonly requestId?: string) { super(message); }
}

let csrfToken = '';
export const setCsrf = (t: string | undefined) => { csrfToken = t ?? ''; };

/** Thin fetch wrapper: same-origin cookies, CSRF header on unsafe methods, errors surfaced as ApiRequestError (never swallowed). */
export async function api<T = unknown>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    method, credentials: 'same-origin',
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(method !== 'GET' ? { 'X-CSRF-Token': csrfToken } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data = parseBody(text);
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/login') && path !== '/auth/me') onUnauthorized?.();
    const e = data as ApiError | undefined;
    throw new ApiRequestError(res.status, errorText(res.status, e), e?.requestId);
  }
  if (data === NOT_JSON) throw new ApiRequestError(res.status, tr('api-lib.serverSentAnswerPanel'));
  return data as T;
}

const NOT_JSON = Symbol('not-json');
/** An answer that is not JSON (a proxy's HTML error page, a cut-off response) must not surface as "Unexpected token <". */
function parseBody(text: string): unknown {
  if (!text) return undefined;
  try { return JSON.parse(text); } catch { return NOT_JSON; }
}
export function errorText(status: number, e: ApiError | undefined | typeof NOT_JSON): string {
  if (e && e !== NOT_JSON) { const m = Array.isArray(e.message) ? e.message.join(', ') : e.message; if (m) return m; }
  if (status === 502 || status === 503 || status === 504) return tr('api-lib.enderiteApiAnsweringMay', { status });
  if (status === 413) return tr('api-lib.tooLargeSend');
  return tr('api-lib.requestFailed', { status });
}

let onUnauthorized: (() => void) | undefined;
/** Called once by the app shell: what to do when the API says the session is gone (signed out elsewhere, expired, disabled). */
export const setUnauthorizedHandler = (fn: (() => void) | undefined) => { onUnauthorized = fn; };

/** Raw-body upload (used for manual server JARs). Same CSRF/cookie rules as `api`. */
export async function upload<T = unknown>(path: string, file: File): Promise<T> {
  const res = await fetch(`/api/v1${path}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream', 'X-CSRF-Token': csrfToken }, body: file });
  const data = parseBody(await res.text());
  if (!res.ok) {
    if (res.status === 401) onUnauthorized?.();
    const e = data === NOT_JSON ? undefined : data as ApiError | undefined;
    throw new ApiRequestError(res.status, errorText(res.status, e), e?.requestId);
  }
  return (data === NOT_JSON ? undefined : data) as T;
}

/** Like `upload`, with byte progress (fetch cannot report upload progress). */
export function uploadWithProgress<T = unknown>(path: string, file: File, onProgress: (loaded: number, total: number) => void, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', `/api/v1${path}`);
    x.withCredentials = true;
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.setRequestHeader('X-CSRF-Token', csrfToken);
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded, e.total); };
    x.onerror = () => reject(new Error(tr('api-lib.uploadFailedNetworkError')));
    x.onabort = () => reject(new Error(tr('api-lib.uploadWasCancelled')));
    x.onload = () => {
      let data: unknown;
      try { data = x.responseText ? JSON.parse(x.responseText) : undefined; } catch { data = undefined; }
      if (x.status >= 200 && x.status < 300) return resolve(data as T);
      const e = data as ApiError | undefined;
      reject(new ApiRequestError(x.status, Array.isArray(e?.message) ? e.message.join(', ') : e?.message ?? tr('api-lib.uploadFailed', { status: x.status }), e?.requestId));
    };
    signal?.addEventListener('abort', () => x.abort());
    x.send(file);
  });
}
