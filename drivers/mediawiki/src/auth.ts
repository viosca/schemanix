/**
 * Formats an OAuth 2.0 Bearer token into an `Authorization` header value.
 */
export function formatOAuthBearerHeader(rawToken: string): string {
  const clean = rawToken.trim().replace(/^Bearer\s+/i, "").trim();
  return clean ? `Bearer ${clean}` : "";
}

/**
 * Splits a folded `Set-Cookie` header string safely without breaking `Expires=Wed, ...` dates.
 */
export function splitCombinedSetCookieHeader(headerValue: string): string[] {
  const trimmed = headerValue.trim();
  if (!trimmed) return [];
  return trimmed
    .split(/,\s*(?=[A-Za-z0-9!#$%&'*+.^_`|~-]+=)/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * Web-standard in-memory per-origin cookie jar for CLI `BotPassword` sessions.
 */
export class MediaWikiCookieJar {
  private readonly origins = new Map<string, Map<string, string>>();

  private getOriginKey(url: string): string | null {
    try {
      return new URL(url).origin;
    } catch {
      return null;
    }
  }

  setCookiesFromUrl(url: string, rawSetCookies: ReadonlyArray<string>): void {
    const origin = this.getOriginKey(url);
    if (!origin) return;

    let jar = this.origins.get(origin);
    if (!jar) {
      jar = new Map<string, string>();
      this.origins.set(origin, jar);
    }

    for (const raw of rawSetCookies) {
      for (const cookieStr of splitCombinedSetCookieHeader(raw)) {
        const parts = cookieStr.split(";");
        const pair = parts[0]?.trim();
        if (!pair) continue;
        const eqIdx = pair.indexOf("=");
        if (eqIdx <= 0) continue;

        const name = pair.slice(0, eqIdx).trim();
        const value = pair.slice(eqIdx + 1).trim();
        if (!name) continue;

        let expired = value.toLowerCase() === "deleted";
        for (let i = 1; i < parts.length; i++) {
          const attr = parts[i].trim().toLowerCase();
          if (attr.startsWith("max-age=")) {
            const maxAge = Number(attr.slice(8).trim());
            if (Number.isFinite(maxAge) && maxAge <= 0) {
              expired = true;
            }
          }
        }

        if (expired) {
          jar.delete(name);
        } else {
          jar.set(name, value);
        }
      }
    }

    if (jar.size === 0) {
      this.origins.delete(origin);
    }
  }

  getCookieHeader(url: string): string | undefined {
    const origin = this.getOriginKey(url);
    if (!origin) return undefined;
    const jar = this.origins.get(origin);
    if (!jar || jar.size === 0) return undefined;
    return Array.from(jar.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }

  hasCookiesForUrl(url: string): boolean {
    return Boolean(this.getCookieHeader(url));
  }

  clear(): void {
    this.origins.clear();
  }
}
