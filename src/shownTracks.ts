import type { DraftState, Fresh } from './Draft'
import type { Track } from './lms'
import { isSpouseHidden, type Spouse } from './spouse.ts'

/** Whether Fresh only would leave this track out of the draft. */
export const isPlayedOut = (t: Track, plays: DraftState['plays'], fresh: Fresh) =>
  fresh.on && !!plays && (plays[String(t.id)] ?? 0) > fresh.max

/** The seed track stays whatever its play count or artist: it's what the mix is built from. */
export function shownTracks(draft: DraftState, fresh: Fresh, spouse: Spouse): Track[] {
  const seed = draft.seed.kind === 'track' ? String(draft.seed.id) : null
  return draft.tracks.filter(
    (t) => String(t.id) === seed || (!isPlayedOut(t, draft.plays, fresh) && !isSpouseHidden(t, spouse)),
  )
}
