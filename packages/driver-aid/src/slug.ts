export interface AidStoryCardLike {
  id: string;
  title?: string | null;
  type?: string | null;
  keys?: string | null;
  value?: string | null;
  description?: string | null;
  isPinned?: boolean | null;
  isSpoiler?: boolean | null;
  showInStoryCards?: boolean | null;
  useForCharacterCreation?: boolean | null;
  factionName?: string | null;
  updatedAt?: string | null;
  deletedAt?: string | null;
}

/**
 * Sanitizes a user-supplied title into a POSIX-safe verbatim filename segment.
 * Preserves spaces, brackets, quotes, and punctuation; maps `/` -> `∕` (`U+2215`)
 * and strips NUL (`\0`).
 */
export function sanitizeSegment(name: string | null | undefined, fallback = "Untitled"): string {
  if (!name || typeof name !== "string") return fallback;
  let cleaned = name.replace(/\0/g, "").replace(/\//g, "\u2215");

  if (cleaned.trim().length === 0) {
    return fallback;
  }

  if (cleaned === "." || cleaned === "..") {
    cleaned = `${cleaned}_item`;
  }

  return cleaned;
}

/**
 * Reverses VFS `/` -> `∕` (`U+2215`) mapping when converting a segment back to a title.
 */
export function unsanitizeSegment(segment: string): string {
  return segment.replace(/\u2215/g, "/");
}

export function formatEntityDirName(title: string | null | undefined, shortId: string): string {
  return `${sanitizeSegment(title)}--${shortId}`;
}

export function extractShortIdFromSegment(segment: string): string {
  const idx = segment.lastIndexOf("--");
  if (idx !== -1 && idx + 2 < segment.length) {
    return segment.slice(idx + 2);
  }
  return segment;
}

export interface CardFileEntry<T extends AidStoryCardLike = AidStoryCardLike> {
  fileName: string;
  card: T;
}

export interface AidContainerLike {
  shortId: string;
  title?: string | null;
}

export interface ContainerDirEntry<T extends AidContainerLike = AidContainerLike> {
  dirName: string;
  item: T;
}

const RESERVED_CONTAINER_NAMES = new Set([".", "..", "active", "trash", "by-tag"]);
const RESERVED_CARD_NAMES = new Set([".", "..", "pinned", "by-type"]);

/**
 * Deterministically maps adventures or scenarios to verbatim unique directory names
 * (`Title`, `Title__2`, ...).
 */
export function buildContainerDirMap<T extends AidContainerLike>(
  items: ReadonlyArray<T>
): ContainerDirEntry<T>[] {
  const used = new Set<string>();
  const result: ContainerDirEntry<T>[] = [];

  for (const item of items) {
    let base = sanitizeSegment(item.title, item.shortId);
    if (RESERVED_CONTAINER_NAMES.has(base)) {
      base = `${base}_item`;
    }
    let candidate = base;
    if (used.has(candidate)) {
      let counter = 2;
      while (used.has(`${base}__${counter}`)) {
        counter++;
      }
      candidate = `${base}__${counter}`;
    }
    used.add(candidate);
    result.push({ dirName: candidate, item });
  }

  return result;
}

/**
 * Deterministically maps StoryCards to verbatim extensionless filenames (`Title`, `Title__2`, ...).
 */
export function buildCardFileMap<T extends AidStoryCardLike>(
  cards: ReadonlyArray<T>
): CardFileEntry<T>[] {
  const used = new Set<string>();
  const result: CardFileEntry<T>[] = [];

  for (const card of cards) {
    let base = sanitizeSegment(card.title, `Card_${card.id}`);
    if (RESERVED_CARD_NAMES.has(base)) {
      base = `${base}_card`;
    }
    let candidate = base;
    if (used.has(candidate)) {
      let counter = 2;
      while (used.has(`${base}__${counter}`)) {
        counter++;
      }
      candidate = `${base}__${counter}`;
    }
    used.add(candidate);
    result.push({ fileName: candidate, card });
  }

  return result;
}
