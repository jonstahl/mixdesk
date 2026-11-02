import type { DraftState, Fresh } from './Draft'
import type { Track } from './lms'
import { isSpouseHidden, type Spouse } from './spouse'

/** The seed track stays whatever its play count or artist: it's what the mix is built from. */
export function shownTracks(draft: DraftState, fresh: Fresh, spouse: Spouse): Track[] {
  const { plays } = draft
  const byPlays = fresh.on && plays
  if (!byPlays && !spouse.on) return draft.tracks
  const seed = draft.seed.kind === 'track' ? String(draft.seed.id) : null
  return draft.tracks.filter(
    (t) => String(t.id) === seed || ((!byPlays || (plays[String(t.id)] ?? 0) <= fresh.max) && !isSpouseHidden(t, spouse)),
  )
}
