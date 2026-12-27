import { logger } from '../utils/logger.js';

export class ApiClient {
  constructor({ baseUrl = '', apiKey = '', timeoutMs = 8000, defaultHeaders = {} } = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.apiKey = apiKey;
    this.timeoutMs = timeoutMs;
    this.defaultHeaders = defaultHeaders;
  }

  async request(method, path, { body, headers = {}, timeoutMs, query } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs ?? this.timeoutMs);

    let url = path.startsWith('http') ? path : `${this.baseUrl}${path.startsWith('/') ? '' : '/'}${path}`;
    if (query && Object.keys(query).length > 0) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
      }
      const queryString = qs.toString();
      if (queryString) url += `${url.includes('?') ? '&' : '?'}${queryString}`;
    }

    const finalHeaders = {
      Accept: 'application/json',
      ...this.defaultHeaders,
      ...headers,
    };
    if (this.apiKey && !finalHeaders.Authorization) {
      finalHeaders.Authorization = `Bearer ${this.apiKey}`;
    }
    if (body !== undefined && !finalHeaders['Content-Type']) {
      finalHeaders['Content-Type'] = 'application/json';
    }

    try {
      const res = await fetch(url, {
        method,
        headers: finalHeaders,
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
        signal: controller.signal,
      });
      const contentType = res.headers.get('content-type') || '';
      const data = contentType.includes('application/json')
        ? await res.json().catch(() => null)
        : await res.text().catch(() => '');

      if (!res.ok) {
        logger.debug(`API ${method} ${path} failed`, { status: res.status });
      }
      return { ok: res.ok, status: res.status, data, headers: res.headers };
    } catch (err) {
      const isTimeout = err?.name === 'AbortError';
      const errorCode = isTimeout ? 'API_TIMEOUT' : 'API_NETWORK_ERROR';
      logger.error(`API ${method} ${path} ${errorCode}`, err);
      return {
        ok: false,
        status: isTimeout ? 504 : 502,
        data: { error: { code: errorCode, message: err.message, retryable: true } },
        headers: new Headers(),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  get(path, opts) {
    return this.request('GET', path, opts);
  }

  post(path, body, opts) {
    return this.request('POST', path, { ...opts, body });
  }

  patch(path, body, opts) {
    return this.request('PATCH', path, { ...opts, body });
  }

  delete(path, opts) {
    return this.request('DELETE', path, opts);
  }
}
