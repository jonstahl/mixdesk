/**
 * Christmas mode: offered through December, it plays the library's Christmas
 * music in a random order, giving each track at most PLAYS_PER_SEASON plays a
 * season. The server works out what's left (see lms.getChristmas); this file
 * decides when the season is and what order to play it in.
 */

export const PLAYS_PER_SEASON = 2

/** Christmas mode is only offered in December, by this device's clock. */
export const isChristmasSeason = (now = new Date()) => now.getMonth() === 11

/** The start of this season (1 December, local midnight) in epoch seconds. */
export const seasonStart = (now = new Date()) => Math.floor(new Date(now.getFullYear(), 11, 1).getTime() / 1000)

/**
 * A random order that spreads each artist's tracks across the whole run, so a
 * shuffle doesn't put three tracks from the same album side by side. Each
 * artist's tracks are shuffled, then spaced evenly from a random start.
 */
export function spreadShuffle<T extends { artist: number }>(tracks: T[]): T[] {
  const byArtist = new Map<number, T[]>()
  for (const t of tracks) byArtist.set(t.artist, [...(byArtist.get(t.artist) ?? []), t])
  const placed: { t: T; at: number }[] = []
  for (const group of byArtist.values()) {
    shuffle(group)
    const start = Math.random()
    group.forEach((t, i) => placed.push({ t, at: (i + start) / group.length + Math.random() * 0.1 / group.length }))
  }
  return placed.sort((a, b) => a.at - b.at).map((p) => p.t)
}

function shuffle<T>(a: T[]) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
}
