import type { MediaWikiSectionInfo } from "./types.js";

export const DIVISION_SLASH = "\u2215";

/**
 * Encodes a MediaWiki title for single-segment `readdir` listings (converting `/` to `U+2215` `∕`).
 */
export function encodeTitleSegment(title: string): string {
  return title
    .replace(/[\x00-\x1f\x7f]/g, " ")
    .replace(/\//g, DIVISION_SLASH)
    .trim();
}

/**
 * Decodes a single VFS segment back to a MediaWiki title (converting `U+2215` `∕` back to `/`).
 */
export function decodeTitleSegment(segment: string): string {
  return segment.replace(/\u2215/g, "/");
}

export const RESERVED_PAGE_CHILDREN = new Set([
  "title",
  "summary",
  "source",
  "html",
  "sections",
  "categories",
  "links",
  "templates",
  "revisions",
  "talk",
  "wikidata"
]);

/**
 * Splits `/pages/<...>` segments into the MediaWiki title (supporting literal `/` in titles
 * such as `TCP/IP` or `OS/2`) and any trailing reserved page attribute path.
 */
export function splitPageAndAttrSegments(restSegments: ReadonlyArray<string>): {
  rawTitle: string;
  attrSegments: string[];
} {
  for (let i = 1; i < restSegments.length; i++) {
    if (RESERVED_PAGE_CHILDREN.has(restSegments[i])) {
      return {
        rawTitle: restSegments.slice(0, i).map(decodeTitleSegment).join("/"),
        attrSegments: restSegments.slice(i)
      };
    }
  }
  return {
    rawTitle: restSegments.map(decodeTitleSegment).join("/"),
    attrSegments: []
  };
}

export interface SectionEntryMapping {
  fileName: string;
  sectionIndex: number;
  title: string;
  level: number;
  number: string;
  anchor: string;
}

/**
 * Builds deterministic, collision-safe section filenames (`00 Lead`, `01 ...`) mapped to section indices.
 */
export function buildSectionEntryMap(
  sections: ReadonlyArray<MediaWikiSectionInfo>
): SectionEntryMapping[] {
  const maxIndex = sections.reduce((m, s) => Math.max(m, s.index), 0);
  const padWidth = Math.max(2, String(maxIndex).length);

  const out: SectionEntryMapping[] = [
    {
      fileName: `${"0".repeat(padWidth)} Lead`,
      sectionIndex: 0,
      title: "Lead",
      level: 1,
      number: "0",
      anchor: ""
    }
  ];

  const usedNames = new Set<string>([out[0].fileName]);

  for (const sec of sections) {
    const cleanTitle = encodeTitleSegment(sec.line) || `Section ${sec.index}`;
    const baseName = `${String(sec.index).padStart(padWidth, "0")} ${cleanTitle}`;
    let fileName = baseName;
    let suffix = 2;
    while (usedNames.has(fileName)) {
      fileName = `${baseName}__${suffix++}`;
    }
    usedNames.add(fileName);
    out.push({
      fileName,
      sectionIndex: sec.index,
      title: sec.line || `Section ${sec.index}`,
      level: sec.level,
      number: sec.number,
      anchor: sec.anchor
    });
  }

  return out;
}
