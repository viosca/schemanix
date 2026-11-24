export interface AidStoryCardLike {
  id: string;
  title?: string | null;
  type?: string | null;
  keys?: string | null;
  value?: string | null;
  description?: string | null;
  isPinned?: boolean | null;
  useForCharacterCreation?: boolean | null;
  updatedAt?: string | null;
}

/**
 * Sanitizes a user-supplied title into a POSIX-safe filename segment.
 */
export function sanitizeSegment(name: string | null | undefined, fallback = "Untitled"): string {
  if (!name || typeof name !== "string") return fallback;
  let cleaned = name
    .replace(/[^\p{L}\p{N}._-]+/gu, "_")
    .replace(/_+/g, "_")
    .replace(/^[._]+|[._]+$/g, "");

  if (cleaned.length > 48) {
    cleaned = cleaned.slice(0, 48).replace(/[._]+$/g, "");
  }

  return cleaned || fallback;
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

/**
 * Deterministically maps StoryCards to unique `<SanitizedTitle>.yaml` filenames,
 * disambiguating duplicate titles as `Title__2.yaml`, `Title__3.yaml`, etc.
 */
export function buildCardFileMap<T extends AidStoryCardLike>(
  cards: ReadonlyArray<T>
): CardFileEntry<T>[] {
  const used = new Set<string>();
  const result: CardFileEntry<T>[] = [];

  for (const card of cards) {
    const base = sanitizeSegment(card.title, `Card_${card.id}`);
    let candidate = `${base}.yaml`;
    if (used.has(candidate)) {
      let counter = 2;
      while (used.has(`${base}__${counter}.yaml`)) {
        counter++;
      }
      candidate = `${base}__${counter}.yaml`;
    }
    used.add(candidate);
    result.push({ fileName: candidate, card });
  }

  return result;
}
