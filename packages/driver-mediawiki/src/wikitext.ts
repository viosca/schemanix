/**
 * Extracts the lead section (everything before the first `== Heading ==` line) from Wikitext.
 */
export function extractLeadSectionWikitext(source: string): string {
  const match = source.match(/^==[^=].*==\s*$/m);
  if (!match || match.index === undefined) return source;
  return source.slice(0, match.index);
}

/**
 * Strips Wikitext templates, tables, references, and markup into clean plain text
 * for wikis that do not have the `TextExtracts` extension installed.
 */
export function stripWikitextToPlainText(wikitext: string): string {
  let text = wikitext;

  // 1. Remove comments and <ref> blocks
  text = text.replace(/<!--[\s\S]*?-->/g, "");
  text = text.replace(/<ref\b[^>]*\/>/gi, "");
  text = text.replace(/<ref\b[^>]*>[\s\S]*?<\/ref>/gi, "");

  // 2. Iteratively strip innermost {{...}} templates/infoboxes and {|...|} tables
  for (let pass = 0; pass < 12; pass++) {
    const next = text.replace(/\{\{[^{}]*\}\}/g, "");
    if (next === text) break;
    text = next;
  }
  text = text.replace(/\{\|[\s\S]*?\|\}/g, "");

  // 3. Strip File/Image/Media/Category links (resolve inner [[...]] first so captions don't break)
  for (let pass = 0; pass < 4; pass++) {
    const next = text.replace(
      /\[\[(?:File|Image|Media|Category):[^[\]]*(?:\[\[[^[\]]*\]\][^[\]]*)*\]\]/gi,
      ""
    );
    if (next === text) break;
    text = next;
  }

  // 4. Convert [[target|label]] -> label and [[target]] -> target
  text = text.replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, "$2");
  text = text.replace(/\[\[([^\]]+)\]\]/g, "$1");

  // 5. Convert [https://... label] -> label and bare [https://...] -> ""
  text = text.replace(/\[https?:\/\/[^\s\]]+\s+([^\]]+)\]/gi, "$1");
  text = text.replace(/\[https?:\/\/[^\]]+\]/gi, "");

  // 6. Remove bold/italic quotes, remaining HTML tags, and decode common entities
  text = text.replace(/'''?/g, "");
  text = text.replace(/<[^>]+>/g, "");
  text = text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&ndash;/gi, "–")
    .replace(/&mdash;/gi, "—");

  text = text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return text ? `${text}\n` : "";
}

/**
 * Synthesizes a plain-text lead summary from raw Wikitext.
 */
export function synthesizeLeadSummary(source: string): string {
  return stripWikitextToPlainText(extractLeadSectionWikitext(source));
}

/**
 * Parses a `#REDIRECT [[Target]]` directive from raw Wikitext, if present.
 */
export function parseRedirectFromWikitext(source: string): string | null {
  const m = source.match(/^\s*#redirect\s*:?\s*\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/i);
  if (!m) return null;
  const target = m[1].trim();
  return target || null;
}
