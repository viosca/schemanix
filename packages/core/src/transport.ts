import type { GraphQLTransport, HttpTransport } from "./index.js";

export interface FetchGraphQLTransportOptions {
  endpoint: string;
  getAuthHeader?: () => string | Promise<string>;
  headers?: Record<string, string>;
  operationNameHeader?: string | false;
  fetchImpl?: typeof fetch;
}

interface GraphQLResponseBody<T> {
  data?: T;
  errors?: Array<{
    message?: string;
    extensions?: {
      code?: string;
      [key: string]: unknown;
    };
  }>;
}

/**
 * Standard Web Fetch GraphQL transport compatible with both Browser and Node runtimes.
 */
export class FetchGraphQLTransport implements GraphQLTransport {
  private readonly endpoint: string;
  private readonly getAuthHeader?: () => string | Promise<string>;
  private readonly extraHeaders: Record<string, string>;
  private readonly operationNameHeader: string | false;
  private readonly fetchImpl: typeof fetch;

  constructor(options: FetchGraphQLTransportOptions) {
    this.endpoint = options.endpoint;
    this.getAuthHeader = options.getAuthHeader;
    this.extraHeaders = options.headers ?? {};
    this.operationNameHeader =
      options.operationNameHeader === undefined
        ? "x-gql-operation-name"
        : options.operationNameHeader;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  async request<T = unknown>(
    operationName: string,
    query: string,
    variables: Record<string, unknown> = {},
    signal?: AbortSignal
  ): Promise<T> {
    if (!operationName) {
      throw new Error("FetchGraphQLTransport.request requires an operationName.");
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(this.operationNameHeader ? { [this.operationNameHeader]: operationName } : {}),
      ...this.extraHeaders
    };

    if (this.getAuthHeader) {
      const auth = (await this.getAuthHeader()).trim();
      if (auth) {
        headers["Authorization"] = auth;
      }
    }

    const response = await this.fetchImpl(this.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        operationName,
        query,
        variables
      }),
      signal
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `HTTP ${response.status} ${response.statusText} from ${this.endpoint}: ${errorText}`
      );
    }

    const result = (await response.json()) as GraphQLResponseBody<T>;

    if (result.errors && result.errors.length > 0) {
      const formatted = result.errors
        .map((err) => {
          const code = err.extensions?.code ?? "GRAPHQL_ERROR";
          return `[${code}] ${err.message ?? "Unknown GraphQL error"}`;
        })
        .join("; ");
      throw new Error(`GraphQL Error in ${operationName}: ${formatted}`);
    }

    if (result.data === undefined) {
      throw new Error(`GraphQL response for ${operationName} contained no data.`);
    }

    return result.data;
  }
}

export interface FetchHttpTransportOptions {
  headers?: Record<string, string>;
  userAgent?: string;
  apiUserAgent?: string;
  getAuthHeaders?: (url: string) => Record<string, string> | Promise<Record<string, string>>;
  getCookieHeader?: (url: string) => string | undefined | Promise<string | undefined>;
  onSetCookie?: (url: string, setCookies: string[]) => void | Promise<void>;
  credentials?: RequestCredentials;
  fetchImpl?: typeof fetch;
}

function extractSetCookieHeaders(headers: Headers): string[] {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof withGetSetCookie.getSetCookie === "function") {
    return withGetSetCookie.getSetCookie().filter(Boolean);
  }
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}

/**
 * Standard Web Fetch HTTP transport compatible with both Browser and Node runtimes.
 */
export class FetchHttpTransport implements HttpTransport {
  private readonly defaultHeaders: Record<string, string>;
  private readonly userAgent?: string;
  private readonly apiUserAgent?: string;
  private readonly getAuthHeaders?: (url: string) => Record<string, string> | Promise<Record<string, string>>;
  private readonly getCookieHeader?: (
    url: string
  ) => string | undefined | Promise<string | undefined>;
  private readonly onSetCookie?: (url: string, setCookies: string[]) => void | Promise<void>;
  private readonly credentials?: RequestCredentials;
  private readonly fetchImpl: typeof fetch;

  constructor(options: FetchHttpTransportOptions = {}) {
    this.defaultHeaders = options.headers ?? {};
    this.userAgent = options.userAgent;
    this.apiUserAgent = options.apiUserAgent;
    this.getAuthHeaders = options.getAuthHeaders;
    this.getCookieHeader = options.getCookieHeader;
    this.onSetCookie = options.onSetCookie;
    this.credentials = options.credentials;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  async fetch(url: string, init?: RequestInit): Promise<Response> {
    if (init?.signal?.aborted) {
      const reason = init.signal.reason;
      throw reason instanceof Error ? reason : new Error("Request aborted");
    }

    const mergedHeaders = new Headers();
    for (const [k, v] of Object.entries(this.defaultHeaders)) {
      mergedHeaders.set(k, v);
    }
    if (this.userAgent) {
      mergedHeaders.set("User-Agent", this.userAgent);
    }
    if (this.apiUserAgent) {
      mergedHeaders.set("Api-User-Agent", this.apiUserAgent);
    }
    if (this.getAuthHeaders) {
      const authHeaders = await this.getAuthHeaders(url);
      for (const [k, v] of Object.entries(authHeaders)) {
        if (v) mergedHeaders.set(k, v);
      }
    }
    if (this.getCookieHeader) {
      const cookie = (await this.getCookieHeader(url))?.trim();
      if (cookie) {
        mergedHeaders.set("Cookie", cookie);
      }
    }
    if (init?.headers) {
      const callerHeaders = new Headers(init.headers);
      callerHeaders.forEach((value, key) => {
        mergedHeaders.set(key, value);
      });
    }

    const requestInit: RequestInit = {
      ...init,
      headers: mergedHeaders
    };
    if (requestInit.credentials === undefined && this.credentials !== undefined) {
      requestInit.credentials = this.credentials;
    }

    const response = await this.fetchImpl(url, requestInit);

    if (this.onSetCookie) {
      const setCookies = extractSetCookieHeaders(response.headers);
      if (setCookies.length > 0) {
        await this.onSetCookie(url, setCookies);
      }
    }

    return response;
  }
}
