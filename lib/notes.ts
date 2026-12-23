/**
 * Pure note-merge decisions (no I/O), so they can be unit tested.
 * A plain-text note attaches to the same sender's reel/post if they were received
 * within NOTE_WINDOW_MS of each other, in either order.
 */

export const NOTE_WINDOW_MS = 3 * 60 * 1000;

interface TimedItem {
  senderId: string | null;
  /** ms since epoch */
  at: number;
}

/**
 * Which reel does a note (sent at `note.at`) attach to?
 * Prefers the latest reel at/before the note within the window; otherwise the earliest
 * reel after it within the window (someone who writes the note first, or messages that come in out of order).
 */
export function pickReelForNote<T extends TimedItem>(
  note: TimedItem,
  reels: readonly T[],
  windowMs = NOTE_WINDOW_MS,
): T | null {
  let before: T | null = null;
  let after: T | null = null;
  for (const r of reels) {
    if (r.senderId !== note.senderId || !Number.isFinite(r.at)) continue;
    const d = r.at - note.at;
    if (d <= 0 && -d <= windowMs) {
      if (!before || r.at > before.at) before = r;
    } else if (d > 0 && d <= windowMs) {
      if (!after || r.at < after.at) after = r;
    }
  }
  return before ?? after;
}

/**
 * Which standalone notes (received before a new reel) get merged into that reel?
 * All same-sender notes within the window at/before the reel, in chronological order.
 */
export function pickNotesForReel<T extends TimedItem>(
  reel: TimedItem,
  notes: readonly T[],
  windowMs = NOTE_WINDOW_MS,
): T[] {
  return notes
    .filter((n) => {
      if (n.senderId !== reel.senderId || !Number.isFinite(n.at)) return false;
      const d = reel.at - n.at;
      return d >= 0 && d <= windowMs;
    })
    .sort((a, b) => a.at - b.at);
}

/** Join note texts with "\n", skipping empties. Returns null when nothing is left. */
export function joinNotes(...parts: (string | null | undefined)[]): string | null {
  const kept = parts.map((p) => p?.trim()).filter((p): p is string => !!p);
  return kept.length ? kept.join('\n') : null;
}
