// SPDX-License-Identifier: MIT

/** One SCIM request and the response the Worker gave it, as capture mode records it. */
export interface CapturedExchange {
  readonly capturedAt: string;
  readonly request: {
    readonly method: string;
    readonly path: string;
    readonly query: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: unknown;
  };
  readonly response: {
    readonly status: number;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: unknown;
  };
}

/** Headers never written to a capture: credentials and session state. */
const DROPPED_HEADERS = new Set(['authorization', 'cookie', 'set-cookie', 'proxy-authorization']);

function headersOf(headers: Headers): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of headers) {
    if (!DROPPED_HEADERS.has(name.toLowerCase())) kept[name.toLowerCase()] = value;
  }
  return kept;
}

function parseBody(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Records one exchange; the caller passes the request body it read before the handler consumed it. */
export async function captureExchange(
  request: Request,
  requestBody: string,
  response: Response,
): Promise<CapturedExchange> {
  const url = new URL(request.url);
  return {
    capturedAt: new Date().toISOString(),
    request: {
      method: request.method,
      path: url.pathname,
      // Decoded, so a filter reads as the identity provider wrote it.
      query: decodeURIComponent(url.search.replaceAll('+', ' ')),
      headers: headersOf(request.headers),
      body: parseBody(requestBody),
    },
    response: {
      status: response.status,
      headers: headersOf(response.headers),
      body: parseBody(await response.clone().text()),
    },
  };
}

/** Keys whose string values are personal data, by the placeholder family that replaces them. */
const PERSONAL_KEYS: Readonly<Record<string, string>> = {
  username: 'user',
  displayname: 'name',
  formatted: 'name',
  givenname: 'given',
  familyname: 'family',
  middlename: 'middle',
  nickname: 'name',
  externalid: 'external',
  employeenumber: 'employee',
  streetaddress: 'street',
  postalcode: 'postal',
  display: 'name',
  title: 'title',
};

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const IS_EMAIL = new RegExp(`^${EMAIL.source}$`);
/** Multi-valued attributes whose `value` is personal data that is not an email. */
const PERSONAL_VALUES: Readonly<Record<string, string>> = {
  phonenumbers: 'phone',
  ims: 'im',
  photos: 'photo',
};
const BEARER = /\bBearer\s+[\w.~+/=-]+/gi;
const TOKEN_KEYS = new Set(['token', 'secret', 'password', 'access_token', 'client_secret']);

/**
 * Replaces personal data and credentials in captured exchanges with stable placeholders, so a
 * capture of a real identity provider's traffic can become a public test fixture: every email
 * becomes `user<n>@example.com`, names, user names, external ids and similar values become
 * `<kind>-<n>`, tokens become `<redacted>`, and the capture's own origin becomes
 * `https://scim.example.com`. The same original value always maps to the same placeholder, so
 * references between requests (a filter on a userName, a manager id) still line up.
 */
export function createRedactor(origin?: string) {
  const seen = new Map<string, string>();
  const counters = new Map<string, number>();
  const placeholder = (family: string, original: string, make: (n: number) => string) => {
    const key = `${family}\u0000${original}`;
    const known = seen.get(key);
    if (known) return known;
    const next = (counters.get(family) ?? 0) + 1;
    counters.set(family, next);
    const value = make(next);
    seen.set(key, value);
    return value;
  };
  // A placeholder email is already redacted, and must not be mapped again.
  const email = (value: string) =>
    /^user\d+@example\.com$/.test(value)
      ? value
      : placeholder('email', value.toLowerCase(), (n) => `user${n}@example.com`);
  const text = (value: string): string => {
    let result = origin ? value.split(origin).join('https://scim.example.com') : value;
    result = result.replace(BEARER, 'Bearer <redacted>');
    return result.replace(EMAIL, (match) => email(match));
  };
  const redact = (value: unknown, key = '', parent = ''): unknown => {
    if (typeof value === 'string') {
      const lower = key.toLowerCase();
      if (TOKEN_KEYS.has(lower)) return '<redacted>';
      const family =
        PERSONAL_KEYS[lower] ?? (lower === 'value' ? PERSONAL_VALUES[parent.toLowerCase()] : undefined);
      if (family && !IS_EMAIL.test(value)) return placeholder(family, value, (n) => `${family}-${n}`);
      return text(value);
    }
    if (Array.isArray(value)) return value.map((entry) => redact(entry, key, parent));
    if (typeof value === 'object' && value !== null) {
      return Object.fromEntries(
        Object.entries(value).map(([name, entry]) => [name, redact(entry, name, key)]),
      );
    }
    return value;
  };
  const substitute = (value: string): string => {
    let result = value;
    const originals = [...seen].toSorted(([left], [right]) => right.length - left.length);
    for (const [key, replacement] of originals) {
      const original = key.slice(key.indexOf('\u0000') + 1);
      if (original.length >= 3) result = result.split(original).join(replacement);
    }
    return text(result);
  };
  return (exchanges: readonly CapturedExchange[]): CapturedExchange[] => {
    // A capture is JSON throughout, so each redacted copy has the same shape.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const redacted = exchanges.map((exchange) => redact(exchange) as CapturedExchange);
    // Filters name users in the query string, possibly before the request that created them, so
    // queries and paths are rewritten last, with every value the bodies mapped.
    return redacted.map((exchange) => ({
      ...exchange,
      request: {
        ...exchange.request,
        path: substitute(exchange.request.path),
        query: substitute(exchange.request.query),
      },
    }));
  };
}
