import type { GraphQLTransport } from "./index.js";

export interface FetchGraphQLTransportOptions {
  endpoint: string;
  getAuthHeader?: () => string | Promise<string>;
  headers?: Record<string, string>;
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
  private readonly fetchImpl: typeof fetch;

  constructor(options: FetchGraphQLTransportOptions) {
    this.endpoint = options.endpoint;
    this.getAuthHeader = options.getAuthHeader;
    this.extraHeaders = options.headers ?? {};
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
      "x-gql-operation-name": operationName,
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
