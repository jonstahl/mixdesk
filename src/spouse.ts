import type { Track } from './lms'

/** Spouse mode: leave the chosen artists out of mixes. The server keeps the choice (see lms.getSpouse). */
export type SpouseArtist = { id: number; name: string }
export type Spouse = { on: boolean; artists: SpouseArtist[] }

/** Whether spouse mode would leave this track out. A track with several artists has several ids. */
export function isSpouseHidden(t: Track, s: Spouse): boolean {
  if (!s.on || !s.artists.length) return false
  const ids = t.artist_id ? String(t.artist_id).split(',') : []
  if (ids.length) return s.artists.some((a) => ids.includes(String(a.id)))
  const name = t.artist?.trim().toLowerCase()
  return !!name && s.artists.some((a) => a.name.toLowerCase() === name)
}
