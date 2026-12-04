export interface MediaWikiNamespaceInfo {
  id: number;
  name: string;
  canonical?: string;
  case?: string;
  subpages: boolean;
  content: boolean;
}

export interface MediaWikiSiteInfo {
  sitename: string;
  dbname: string;
  lang: string;
  base: string;
  mainpage: string;
  generator: string;
  scriptpath: string;
  articlepath: string;
  case: "first-letter" | "case-sensitive";
  wikibaseRepoUrl?: string;
  namespaces: Record<number, MediaWikiNamespaceInfo>;
  namespaceByName: Record<string, number>;
}

export interface MediaWikiProtectionRule {
  type: string;
  level: string;
  expiry?: string;
}

export interface MediaWikiPageSummary {
  pageid?: number;
  ns: number;
  title: string;
  missing: boolean;
  redirect: boolean;
  redirectTarget?: string;
  length?: number;
  touched?: string;
  lastrevid?: number;
  watchers?: number;
  contentmodel?: string;
  pagelanguage?: string;
  fullurl?: string;
  extract?: string;
  description?: string;
  wikibaseItem?: string;
  lastrevUser?: string;
  categories: string[];
  protection: MediaWikiProtectionRule[];
}

export interface GetPagesOptions {
  followRedirects?: boolean;
  includeExtracts?: boolean;
  signal?: AbortSignal;
}

export interface MediaWikiBatchPagesResult {
  pages: MediaWikiPageSummary[];
  normalizedMap: Record<string, string>;
  redirectMap: Record<string, string>;
}

export interface MediaWikiRevisionMeta {
  revid: number;
  parentid?: number;
  user?: string;
  timestamp?: string;
  size?: number;
  comment?: string;
}

export interface MediaWikiRevisionRecord extends MediaWikiRevisionMeta {
  pageid?: number;
  ns?: number;
  title?: string;
  content: string;
}

export interface MediaWikiSectionInfo {
  index: number;
  line: string;
  anchor: string;
  number: string;
  level: number;
  byteoffset?: number;
}

export interface MediaWikiParsedLink {
  ns: number;
  title: string;
  exists: boolean;
}

export interface MediaWikiPageStructure {
  pageid?: number;
  title: string;
  revid?: number;
  sections: MediaWikiSectionInfo[];
  links: MediaWikiParsedLink[];
  templates: MediaWikiParsedLink[];
}

export interface MediaWikiRandomPageEntry {
  id: number;
  ns: number;
  title: string;
}

export interface MediaWikiCategoryMember {
  pageid: number;
  ns: number;
  title: string;
  type: "page" | "subcat" | "file";
  timestamp?: string;
  size?: number;
}

export interface MediaWikiSearchHit {
  pageid?: number;
  ns: number;
  title: string;
  size?: number;
  wordcount?: number;
  timestamp?: string;
  snippet?: string;
}

export interface MediaWikiRecentChange {
  rcid?: number;
  pageid: number;
  revid: number;
  ns: number;
  title: string;
  user?: string;
  timestamp?: string;
  newlen?: number;
  comment?: string;
}

export interface MediaWikiPublicUser {
  userid?: number;
  name: string;
  missing: boolean;
  editcount?: number;
  registration?: string;
  groups: string[];
}

export interface MediaWikiCurrentUser {
  id: number;
  name: string;
  anon: boolean;
  editcount?: number;
  groups: string[];
  rights: string[];
}

export interface MediaWikiEditOptions {
  title: string;
  text: string;
  summary?: string;
  section?: number | "new";
  baserevid?: number;
  createonly?: boolean;
  nocreate?: boolean;
  minor?: boolean;
  signal?: AbortSignal;
}

export interface MediaWikiEditResult {
  result: string;
  pageid?: number;
  title: string;
  newrevid?: number;
  oldrevid?: number;
  newtimestamp?: string;
  nochange?: boolean;
}

export interface MediaWikiMoveOptions {
  from: string;
  to: string;
  reason?: string;
  movetalk?: boolean;
  noredirect?: boolean;
  signal?: AbortSignal;
}

export interface MediaWikiMoveResult {
  from: string;
  to: string;
  reason?: string;
  redirectcreated?: boolean;
  talkfrom?: string;
  talkto?: string;
}

export interface MediaWikiWatchlistEntry {
  ns: number;
  title: string;
  changed?: string;
}

export interface MediaWikiUserContrib {
  userid?: number;
  user: string;
  pageid: number;
  revid: number;
  parentid?: number;
  ns: number;
  title: string;
  timestamp?: string;
  comment?: string;
  size?: number;
}

export interface NormalizedWikibaseSitelink {
  site: string;
  title: string;
  badges?: string[];
  url?: string;
}

export interface NormalizedWikibaseQualifier {
  property: string;
  label?: string;
  datatype?: string;
  snaktype: "value" | "somevalue" | "novalue";
  value: unknown;
  entityId?: string;
  language?: string;
  unit?: string;
  rawTime?: string;
  precision?: number;
}

export interface NormalizedWikibaseStatement {
  property: string;
  label?: string;
  datatype?: string;
  rank: "preferred" | "normal" | "deprecated";
  snaktype: "value" | "somevalue" | "novalue";
  value: unknown;
  entityId?: string;
  language?: string;
  unit?: string;
  rawTime?: string;
  precision?: number;
  qualifiers?: Record<string, NormalizedWikibaseQualifier[]>;
}

export interface NormalizedWikibaseEntity {
  id: string;
  redirectFrom?: string;
  type: string;
  modified?: string;
  label: string | null;
  description: string | null;
  aliases: string[];
  labels: Record<string, string>;
  descriptions: Record<string, string>;
  claims: Record<string, NormalizedWikibaseStatement[]>;
  propertyIds: Record<string, string>;
  sitelinks: Record<string, NormalizedWikibaseSitelink>;
}


