export const MEDIAWIKI_DEFAULT_PRESET = "wikipedia";

export const MEDIAWIKI_SITE_PRESETS: Readonly<Record<string, string>> = {
  wikipedia: "https://en.wikipedia.org/w/api.php",
  wiktionary: "https://en.wiktionary.org/w/api.php",
  wikisource: "https://en.wikisource.org/w/api.php",
  wikibooks: "https://en.wikibooks.org/w/api.php",
  wikiversity: "https://en.wikiversity.org/w/api.php",
  wikidata: "https://www.wikidata.org/w/api.php",
  commons: "https://commons.wikimedia.org/w/api.php",
  mediawiki: "https://www.mediawiki.org/w/api.php",
  uesp: "https://en.uesp.net/w/api.php"
};

export interface ResolvedEndpointSpec {
  directEndpoint?: string;
  probeCandidates?: string[];
}

const WIKIMEDIA_LANG_PRESET_RE =
  /^([a-z]{2,12}(?:-[a-z0-9]{1,12})?)\.(wikipedia|wiktionary|wikisource|wikibooks|wikiversity)$/i;

/**
 * Resolves a MediaWiki site preset (e.g. `wikipedia`, `fr.wikipedia`, `uesp`)
 * or arbitrary wiki URL into a direct `api.php` endpoint or ordered probe candidates.
 */
export function resolveSiteEndpointCandidates(siteOrUrl?: string): ResolvedEndpointSpec {
  const raw = siteOrUrl?.trim();
  if (!raw) {
    return { directEndpoint: MEDIAWIKI_SITE_PRESETS[MEDIAWIKI_DEFAULT_PRESET] };
  }

  const lower = raw.toLowerCase();
  if (lower in MEDIAWIKI_SITE_PRESETS) {
    return { directEndpoint: MEDIAWIKI_SITE_PRESETS[lower] };
  }

  const langMatch = raw.match(WIKIMEDIA_LANG_PRESET_RE);
  if (langMatch) {
    const lang = langMatch[1].toLowerCase();
    const project = langMatch[2].toLowerCase();
    return { directEndpoint: `https://${lang}.${project}.org/w/api.php` };
  }

  const hasScheme = /^https?:\/\//i.test(raw);
  if (!hasScheme && !raw.includes(".") && !/^localhost(?::\d+)?(?:\/|$)/i.test(raw)) {
    throw new Error(
      `Unknown MediaWiki site preset '${raw}'. Pass a known preset (wikipedia, fr.wikipedia, wiktionary, wikidata, uesp, ...) or a wiki URL.`
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(hasScheme ? raw : `https://${raw}`);
  } catch {
    throw new Error(`Invalid MediaWiki site URL: '${raw}'`);
  }

  const pathname = parsed.pathname.replace(/\/+$/, "");
  if (pathname.toLowerCase().endsWith("/api.php")) {
    return { directEndpoint: `${parsed.origin}${pathname}` };
  }

  let basePrefix = pathname;
  const wikiIdx = basePrefix.toLowerCase().indexOf("/wiki/");
  if (wikiIdx !== -1) {
    basePrefix = basePrefix.slice(0, wikiIdx);
  } else if (basePrefix.toLowerCase().endsWith("/wiki")) {
    basePrefix = basePrefix.slice(0, -5);
  } else if (basePrefix.toLowerCase().endsWith("/index.php")) {
    basePrefix = basePrefix.slice(0, -10);
  }
  basePrefix = basePrefix.replace(/\/+$/, "");

  const candidates: string[] = [];
  const pushUnique = (url: string) => {
    if (!candidates.includes(url)) candidates.push(url);
  };

  if (basePrefix) {
    pushUnique(`${parsed.origin}${basePrefix}/w/api.php`);
    pushUnique(`${parsed.origin}${basePrefix}/api.php`);
  }
  pushUnique(`${parsed.origin}/w/api.php`);
  pushUnique(`${parsed.origin}/api.php`);

  return { probeCandidates: candidates };
}
