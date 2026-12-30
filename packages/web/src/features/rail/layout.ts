/** One card in a margin rail: where its text starts and how tall the card is, in rail pixels. */
export interface RailItem {
  key: string;
  /** Top of the card's anchor text, relative to the top of the rail. */
  top: number;
  /** Where the text starts in its line: of two on one line, the first that is read comes first. */
  left?: number;
  height: number;
}

/**
 * Places margin cards next to their text without overlaps. Cards keep their anchor's height where
 * they can; a card that would overlap the one above is pushed down. When a card is active it sits
 * exactly at its anchor and the cards above it move up to make room, the way a reader expects the
 * card they are looking at to line up with its text.
 */
export function layoutRail(
  items: readonly RailItem[],
  activeKey?: string | null,
  gap = 8,
): Map<string, number> {
  const sorted = [...items].sort(
    (a, b) => a.top - b.top || (a.left ?? 0) - (b.left ?? 0) || (a.key < b.key ? -1 : 1),
  );
  const y = sorted.map((i) => Math.max(0, i.top));
  const active = activeKey ? sorted.findIndex((i) => i.key === activeKey) : -1;
  const start = Math.max(active, 0);
  // Downwards from the active card (or the first): push each card below the one before it.
  for (let i = start + 1; i < sorted.length; i++) {
    y[i] = Math.max(y[i]!, y[i - 1]! + sorted[i - 1]!.height + gap);
  }
  if (active > 0) {
    // Upwards from the active card: lift each card above the one after it.
    for (let i = active - 1; i >= 0; i--) {
      y[i] = Math.min(y[i]!, y[i + 1]! - sorted[i]!.height - gap);
    }
    // Cards lifted above the top of the rail come back down, and push the rest along.
    if (y[0]! < 0) {
      y[0] = 0;
      for (let i = 1; i < sorted.length; i++) {
        y[i] = Math.max(y[i]!, y[i - 1]! + sorted[i - 1]!.height + gap);
      }
    }
  }
  return new Map(sorted.map((item, i) => [item.key, y[i]!]));
}
