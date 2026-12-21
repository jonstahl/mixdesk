// Thin client for LMS's JSON-RPC endpoint. Every call is
// ["slim.request", [playerId, [command...]]]; queries return a `result` object.

import type { Fresh } from './Draft'
import type { Spouse } from './spouse'

export type Track = {
  id: number
  title: string
  artist?: string
  artist_id?: string
  album?: string
  album_id?: string
  coverid?: string
  duration?: number
  year?: string
  tracknum?: string
  disc?: string
  musicmagic_mixable?: string
  'playlist index'?: number
}

export type Status = {
  mode: 'play' | 'pause' | 'stop'
  time: number
  duration?: number
  volume: number
  power: number
  currentIndex: number
  trackCount: number
  playlistTimestamp: number
  repeat: number
}

export type Player = { playerid: string; name: string; connected: number; isplaying: number }

// Tag letters: a artist, c coverid, d duration, e album_id, l album, y year,
// s artist_id, M MusicIP mixable (t tracknum, i disc for album pages).
// Album title is silently dropped without `l`.
export const TRACK_TAGS = 'tags:acdelysM'

let rpcId = 0

// LMS can stall for seconds (it's single-threaded and resizes artwork
// in-process); past this a request is treated as lost rather than left to
// hold one of the browser's few connections to the server.
const RPC_TIMEOUT_MS = 15000

export async function rpc<T = Record<string, unknown>>(
  player: string,
  cmd: (string | number)[],
  timeoutMs = RPC_TIMEOUT_MS,
): Promise<T> {
  const res = await fetch('/jsonrpc.js', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: ++rpcId, method: 'slim.request', params: [player, cmd] }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) throw new Error(`LMS returned ${res.status}`)
  const body = await res.json()
  return (body.result ?? {}) as T
}

// LMS pre-caches artwork at the sizes skins register (Material registers
// these, in _f mode). Any other size or mode is resized on request, and LMS
// does that on its one thread, stalling every other request including
// play/pause. So round up to a size it already has.
const CACHED_SIZES = [150, 300, 600]

/** Empty when LMS has no artwork for the track (no coverid), so callers can draw their own. */
export function coverUrl(coverid: string | undefined, size = 600) {
  const s = CACHED_SIZES.find((c) => c >= size) ?? CACHED_SIZES[CACHED_SIZES.length - 1]
  return coverid ? `/music/${coverid}/cover_${s}x${s}_f` : ''
}

export async function getPlayers(): Promise<Player[]> {
  const r = await rpc<{ players_loop?: Player[] }>('', ['players', 0, 50])
  return r.players_loop ?? []
}

type RawStatus = Record<string, unknown> & { playlist_loop?: Track[] }

function toStatus(r: RawStatus): Status {
  return {
    mode: (r.mode as Status['mode']) ?? 'stop',
    time: Number(r.time ?? 0),
    duration: r.duration != null ? Number(r.duration) : undefined,
    volume: Number(r['mixer volume'] ?? 0),
    power: Number(r.power ?? 0),
    currentIndex: Number(r.playlist_cur_index ?? 0),
    trackCount: Number(r.playlist_tracks ?? 0),
    playlistTimestamp: Number(r.playlist_timestamp ?? 0),
    repeat: Number(r['playlist repeat'] ?? 0),
  }
}

export async function getStatus(player: string, timeoutMs?: number): Promise<Status> {
  return toStatus(await rpc<RawStatus>(player, ['status', '-', 1, 'tags:'], timeoutMs))
}

const QUEUE_MAX = 1000

export async function getQueue(player: string, max = QUEUE_MAX): Promise<{ status: Status; tracks: Track[] }> {
  // LMS drops any playlist row that has no artist when the artist tags (a, s)
  // are asked for, and the survivors are renumbered, so every row after it
  // slides up a slot and the display lands on the wrong track. Fetch the
  // queue without those tags to keep it positional, then fill the artists in
  // by id from a second request (which may come back short; that's fine).
  const [r, artists] = await Promise.all([
    rpc<RawStatus>(player, ['status', 0, max, 'tags:cdelyM']),
    rpc<RawStatus>(player, ['status', 0, max, 'tags:as']),
  ])
  const byId = new Map<number, Track>()
  for (const t of artists.playlist_loop ?? []) byId.set(t.id, t)
  const tracks = (r.playlist_loop ?? []).map((t) => {
    const a = byId.get(t.id)
    return a ? { ...t, artist: a.artist, artist_id: a.artist_id } : t
  })
  return { status: toStatus(r), tracks }
}

// --- transport -------------------------------------------------------------

export const play = (p: string) => rpc(p, ['play'])
// Bare `pause` toggles, so a press made on stale status would do the opposite.
export const pause = (p: string) => rpc(p, ['pause', 1])
export const next = (p: string) => rpc(p, ['playlist', 'index', '+1'])
export const prev = (p: string) => rpc(p, ['playlist', 'index', '-1'])
export const jumpTo = (p: string, i: number) => rpc(p, ['playlist', 'index', i])
export const seek = (p: string, secs: number) => rpc(p, ['time', secs])
// Walk With Me syncs the two players, then unsyncs the source, which leaves
// the queue and position playing on the destination.
// The source keeps playing on its own afterwards, so it is stopped.
// Walk With Me is a third-party plugin, so moving is only offered with it there.
export function hasMove(): Promise<boolean> {
  return cached('has move', async () => {
    const r = await rpc<{ _can?: number }>('', ['can', 'walkwithme', '?'])
    return r._can === 1
  }).catch(() => false)
}

export async function moveTo(from: string, to: string) {
  await rpc(from, ['walkwithme', `move:${to}`])
  await rpc(from, ['stop'])
}
export const setVolume = (p: string, v: number) => rpc(p, ['mixer', 'volume', Math.round(v)])

// --- queue editing ---------------------------------------------------------

export const removeAt = (p: string, i: number) => rpc(p, ['playlist', 'delete', i])

/**
 * Where a track the user picked at `index` is now. Earlier edits still on their
 * way (a cut, another controller) may have moved it since, so the queue is read
 * again and the copy of that track nearest to `index` is the one meant. `at` is
 * null if the track has already gone.
 */
async function locate(p: string, trackId: number, index: number): Promise<{ at: number | null; current: number }> {
  const r = await rpc<RawStatus>(p, ['status', 0, QUEUE_MAX, 'tags:'])
  const at = (r.playlist_loop ?? []).flatMap((t, i) => (String(t.id) === String(trackId) ? [i] : []))
  return {
    at: at.length ? at.reduce((best, i) => (Math.abs(i - index) < Math.abs(best - index) ? i : best)) : null,
    current: toStatus(r).currentIndex,
  }
}

/** Remove a track the user picked at `index`. */
export async function removeTrack(p: string, trackId: number, index: number) {
  const { at } = await locate(p, trackId, index)
  if (at !== null) await removeAt(p, at)
}

/** Play a track the user picked at `index`. */
export async function jumpToTrack(p: string, trackId: number, index: number) {
  const { at } = await locate(p, trackId, index)
  if (at !== null) await jumpTo(p, at)
}

/** Move a track the user picked at `index` to just after the playing one. */
export async function moveNext(p: string, trackId: number, index: number) {
  const { at, current } = await locate(p, trackId, index)
  if (at === null || at === current || at === current + 1) return
  // Taking a played track out shifts the playing one up a slot.
  await move(p, at, at < current ? current : current + 1)
}

export const move = (p: string, from: number, to: number) => rpc(p, ['playlist', 'move', from, to])

/** Put a track back at an exact position (used for undoing a cut). */
export async function restoreAt(p: string, trackId: number, index: number) {
  await rpc(p, ['playlistcontrol', 'cmd:add', `track_id:${trackId}`])
  const { trackCount } = await getStatus(p)
  if (trackCount - 1 !== index) await move(p, trackCount - 1, index)
}

export type AddMode = 'load' | 'insert' | 'add'

/** load replaces the whole queue; insert goes after the current track; add appends. */
export const addTracks = (p: string, ids: number[], mode: AddMode) =>
  rpc(p, ['playlistcontrol', `cmd:${mode}`, `track_id:${ids.join(',')}`])

export const addAlbum = (p: string, albumId: string | number, mode: AddMode) =>
  rpc(p, ['playlistcontrol', `cmd:${mode}`, `album_id:${albumId}`])

/** Play a track straight away without disturbing the rest of the queue. */
export async function playTrackNow(p: string, trackId: number) {
  await addTracks(p, [trackId], 'insert')
  const { currentIndex, trackCount } = await getStatus(p)
  // An empty queue starts playing the inserted track by itself.
  if (trackCount > 1) await jumpTo(p, currentIndex + 1)
}

/**
 * Put back a queue saved before a bulk change: same tracks, same track playing,
 * same position. LMS adds a track only once per command however often its id is
 * listed, so a queue with repeats goes back in runs that have none.
 */
export async function restoreQueue(p: string, ids: number[], index: number, time: number) {
  const runs: number[][] = [[]]
  let seen = new Set<number>()
  for (const id of ids) {
    if (seen.has(id)) {
      runs.push([])
      seen = new Set()
    }
    seen.add(id)
    runs[runs.length - 1].push(id)
  }
  for (const [i, run] of runs.entries()) await addTracks(p, run, i ? 'add' : 'load')
  if (index > 0) await jumpTo(p, index)
  if (time > 1) await seek(p, time)
}

/**
 * Remove everything before the playing track. LMS can delete a list of tracks
 * in one command, but it removes every copy of each, so that's only used for
 * tracks that don't come up again later in the queue. The rest, and anything
 * the one command left behind, go one at a time.
 */
export async function clearPlayed(p: string, queue: Track[], currentIndex: number) {
  const later = new Set(queue.slice(currentIndex).map((t) => t.id))
  const once = [...new Set(queue.slice(0, currentIndex).map((t) => t.id))].filter((id) => !later.has(id))
  let left = currentIndex
  if (once.length > 1) {
    await rpc(p, ['playlistcontrol', 'cmd:delete', `track_id:${once.join(',')}`])
    const now = await getStatus(p)
    // Played tracks still there: the queue is longer than it would be without them.
    left = Math.max(0, Math.min(now.currentIndex, currentIndex, now.trackCount - (queue.length - currentIndex)))
  }
  for (let i = left - 1; i >= 0; i--) await removeAt(p, i)
}

// --- MusicIP -----------------------------------------------------------------

// Year seeds aren't offered: MusicIP returns nothing for them.
export type Seed = { kind: 'track' | 'album' | 'artist' | 'genre'; id: string | number; label: string }

const SEED_PARAM: Record<Seed['kind'], string> = { track: 'song_id', album: 'album_id', artist: 'artist_id', genre: 'genre_id' }
const seedParam = (s: Seed) => `${SEED_PARAM[s.kind]}:${s.id}`

/** MusicIP can only mix from tracks it has analysed; remote tracks never carry the flag. */
export const isMixable = (t?: Track) => t?.musicmagic_mixable === '1'

/**
 * Albums, artists and genres don't expose the mixable flag in browse queries,
 * but the MusicIP plugin only adds "Create MusicIP Mix" to an object's info
 * menu when it's mixable, which is how Material decides too.
 */
// Info menus hand this player to each plugin's menu hook; without one some
// (TrackStat) die, and LMS logs an error for every lookup.
let menuPlayer = ''
export const setMenuPlayer = (p: string) => {
  menuPlayer = p
}

export function canMix(kind: 'album' | 'artist' | 'genre', id: string | number): Promise<boolean> {
  return cached(`canmix ${kind} ${id}`, async () => {
    const r = await rpc<{ item_loop?: { actions?: { go?: { cmd?: string[] } } }[] }>(menuPlayer, [
      `${kind}info`,
      'items',
      0,
      100,
      `${kind}_id:${id}`,
      'menu:1',
    ])
    return (r.item_loop ?? []).some((i) => i.actions?.go?.cmd?.join(' ') === 'musicip mix')
  })
}

/** Ask MusicIP for a mix without touching the queue. */
export async function previewMix(p: string, seed: Seed): Promise<Track[]> {
  const r = await rpc<{ titles_loop?: Track[] }>(p, ['musicip', 'mix', seedParam(seed), TRACK_TAGS])
  return r.titles_loop ?? []
}

const VARIETY_PREF = 'plugin.musicip:mix_variety'

// MusicIP mixes use a player's own variety when it has one (a player's mix
// settings menu or a skin can set it, and it then sticks), and only fall back
// to the server's. Touching just the server pref leaves such a player
// ignoring the slider, so both are read and written.
export async function getVariety(p: string | null): Promise<number> {
  if (p) {
    const own = await rpc<{ _p2?: string | null }>(p, ['playerpref', VARIETY_PREF, '?'])
    if (own._p2 != null && own._p2 !== '') return Number(own._p2)
  }
  const r = await rpc<{ _p2?: string | null }>('', ['pref', VARIETY_PREF, '?'])
  return Number(r._p2 ?? 0)
}

export async function setVariety(p: string | null, v: number) {
  await rpc('', ['pref', VARIETY_PREF, v])
  if (p) await rpc(p, ['playerpref', VARIETY_PREF, v])
}

// --- search ------------------------------------------------------------------

export type Album = {
  id: number
  album: string
  artist?: string
  artist_id?: number
  artwork_track_id?: string
  year?: number
  textkey?: string
}
export type Artist = { id: number; artist: string; textkey?: string }
export type Genre = { id: number; genre: string; textkey?: string }

export async function search(term: string) {
  const [t, al, ar] = await Promise.all([
    rpc<{ titles_loop?: Track[] }>('', ['titles', 0, 30, `search:${term}`, TRACK_TAGS]),
    rpc<{ albums_loop?: Album[] }>('', ['albums', 0, 12, `search:${term}`, 'tags:alyj']),
    rpc<{ artists_loop?: Artist[] }>('', ['artists', 0, 8, `search:${term}`]),
  ])
  return { tracks: t.titles_loop ?? [], albums: al.albums_loop ?? [], artists: ar.artists_loop ?? [] }
}

export async function searchArtists(term: string): Promise<Artist[]> {
  const r = await rpc<{ artists_loop?: Artist[] }>('', ['artists', 0, 8, `search:${term}`])
  return r.artists_loop ?? []
}

// --- library -------------------------------------------------------------------

// Library data only changes with a rescan, so list fetches are memoised until
// there is one (see libraryChanged). Random albums opt out so "Shuffle" gets a
// fresh set.
const memo = new Map<string, Promise<unknown>>()
function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  if (!memo.has(key)) memo.set(key, load().catch((e) => (memo.delete(key), Promise.reject(e))))
  return memo.get(key) as Promise<T>
}

let lastScan = ''

/**
 * Whether the library has been rescanned since this was last asked, which also
 * forgets everything remembered from before. LMS leaves the time out while a
 * scan is running, so a change only counts once it has finished.
 */
export async function libraryChanged(): Promise<boolean> {
  const r = await rpc<{ lastscan?: Num }>('', ['serverstatus', 0, 0])
  const scan = String(r.lastscan ?? '')
  if (!scan) {
    // Opened mid-scan: what's been read so far may be half a library.
    lastScan ||= 'scanning'
    return false
  }
  if (scan === lastScan) return false
  const first = !lastScan
  lastScan = scan
  if (first) return false
  memo.clear()
  return true
}

const ALBUM_TAGS = 'tags:alyjSs'
const ALL = 10000

// LMS 9.1 answers sort:yearartist with an error, so year order is yearalbum.
export type AlbumSort = 'artflow' | 'album' | 'yearalbum' | 'new' | 'random'

export function getAlbums(filters: string[] = [], sort: AlbumSort = 'artflow', count = ALL): Promise<Album[]> {
  const cmd = ['albums', 0, count, `sort:${sort}`, ALBUM_TAGS, ...filters]
  const load = () => rpc<{ albums_loop?: Album[] }>('', cmd).then((r) => r.albums_loop ?? [])
  return sort === 'random' ? load() : cached(cmd.join(' '), load)
}

export function getAlbum(id: string | number): Promise<Album | undefined> {
  return getAlbums([`album_id:${id}`], 'album', 1).then((a) => a[0])
}

export function getAlbumTracks(id: string | number): Promise<Track[]> {
  return cached(`tracks ${id}`, () =>
    rpc<{ titles_loop?: Track[] }>('', ['titles', 0, 500, `album_id:${id}`, 'sort:tracknum', TRACK_TAGS + 'ti']).then(
      (r) => r.titles_loop ?? [],
    ),
  )
}

export function getGenreArtists(genreId: string): Promise<Artist[]> {
  return cached(`genre artists ${genreId}`, () =>
    rpc<{ artists_loop?: Artist[] }>('', ['artists', 0, ALL, 'role_id:ALBUMARTIST', `genre_id:${genreId}`, 'tags:s']).then(
      (r) => r.artists_loop ?? [],
    ),
  )
}

export function getAlbumArtists(): Promise<Artist[]> {
  return cached('album artists', () =>
    rpc<{ artists_loop?: Artist[] }>('', ['artists', 0, ALL, 'role_id:ALBUMARTIST', 'tags:s']).then((r) => r.artists_loop ?? []),
  )
}

export function getGenres(): Promise<Genre[]> {
  return cached('genres', () =>
    rpc<{ genres_loop?: Genre[] }>('', ['genres', 0, ALL, 'tags:s']).then((r) => r.genres_loop ?? []),
  )
}

export function getYears(): Promise<number[]> {
  return cached('years', () =>
    rpc<{ years_loop?: { year: number }[] }>('', ['years', 0, ALL]).then((r) =>
      (r.years_loop ?? []).map((y) => Number(y.year)).filter((y) => y > 0),
    ),
  )
}

export type LibraryTotals = { albums: number; artists: number; songs: number }

export function getTotals(): Promise<LibraryTotals> {
  return cached('totals', () =>
    rpc<Record<string, number>>('', ['serverstatus', 0, 0]).then((r) => ({
      albums: Number(r['info total albums'] ?? 0),
      artists: Number(r['info total artists'] ?? 0),
      songs: Number(r['info total songs'] ?? 0),
    })),
  )
}

// --- TrackStat ---------------------------------------------------------------------

/**
 * Stats need the Mixdesk plugin's queries (a plugin from before they existed
 * doesn't have them) and TrackStat itself, which they read.
 */
export function hasStats(): Promise<boolean> {
  return cached('has stats', async () => {
    const [ours, theirs] = await Promise.all([
      rpc<{ _can?: number }>('', ['can', 'mixdesk', 'stats', '?']),
      rpc<{ _can?: number }>('', ['can', 'trackstat', 'getrating', '?']),
    ])
    return ours._can === 1 && theirs._can === 1
  }).catch(() => false)
}

/** Material Skin lives at /material/ whatever the home page is; it registers a CLI command of its own. */
export function hasMaterial(): Promise<boolean> {
  return cached('has material', async () => {
    const r = await rpc<{ _can?: number }>('', ['can', 'material-skin', '?'])
    return r._can === 1
  }).catch(() => false)
}

/** Fresh-only mixes need statplays, which plugins from before it existed lack. */
export function hasPlayCounts(): Promise<boolean> {
  return cached('has play counts', async () => {
    const [ours, theirs] = await Promise.all([
      rpc<{ _can?: number }>('', ['can', 'mixdesk', 'statplays', '?']),
      rpc<{ _can?: number }>('', ['can', 'trackstat', 'getrating', '?']),
    ])
    return ours._can === 1 && theirs._can === 1
  }).catch(() => false)
}

/**
 * What TrackStat knows about some tracks, in one request. `plays` is the times
 * each is in the play history (tracks never played are absent). `disliked` is
 * the ids rated 1 star; a plugin from before it answered that leaves it out.
 */
export type TrackFacts = { plays: Record<string, number>; disliked?: Set<string> }

export async function getTrackFacts(ids: (string | number)[]): Promise<TrackFacts> {
  if (!ids.length) return { plays: {}, disliked: new Set() }
  const r = await rpc<{
    available?: Num
    ratings?: Num
    plays_loop?: { id: Num; plays: Num }[]
    disliked_loop?: { id: Num }[]
  }>('', ['mixdesk', 'statplays', `track_id:${ids.join(',')}`])
  if (Number(r.available) !== 1) throw new Error('TrackStat has no history')
  return {
    plays: Object.fromEntries((r.plays_loop ?? []).map((p) => [String(p.id), Number(p.plays)])),
    disliked: Number(r.ratings) === 1 ? new Set((r.disliked_loop ?? []).map((d) => String(d.id))) : undefined,
  }
}

/**
 * A mix as MusicIP gave it, less the tracks rated 1 star, with play counts
 * when the server can count them (`counts`, see hasPlayCounts). One request
 * where the plugin can answer both; otherwise ratings are asked track by track.
 */
export async function vetMix(tracks: Track[], counts: boolean): Promise<{ tracks: Track[]; plays?: Record<string, number> }> {
  const facts = counts && tracks.length ? await getTrackFacts(tracks.map((t) => t.id)).catch(() => null) : null
  const disliked = facts?.disliked
  if (disliked) return { tracks: tracks.filter((t) => !disliked.has(String(t.id))), plays: facts.plays }
  return { tracks: await dropDisliked(tracks), plays: facts?.plays }
}

/** Range in days; 0 is all time. */
export type StatRange = 30 | 365 | 0

export type StatSummary = {
  available: boolean
  plays: number
  tracks: number
  artists: number
  activeDays: number
  /** Epoch seconds of the first play in the range. */
  first: number
  library: number
  rated: number
  /** Tracks per star rating, 1 to 5. */
  stars: Record<number, number>
  /** Plays per local calendar day, as days since 1970-01-01. */
  days: { day: number; plays: number }[]
}

type Num = number | string

export async function getStats(range: StatRange): Promise<StatSummary> {
  // Plays are counted on the viewer's days; LMS only knows UTC.
  const tz = -new Date().getTimezoneOffset() * 60
  const r = await rpc<{
    available?: Num
    plays?: Num
    tracks?: Num
    artists?: Num
    active_days?: Num
    first?: Num
    library?: Num
    rated?: Num
    stars_loop?: { stars: Num; tracks: Num }[]
    days_loop?: { day: Num; plays: Num }[]
  }>('', ['mixdesk', 'stats', `days:${range}`, `tz:${tz}`])
  return {
    available: Number(r.available) === 1,
    plays: Number(r.plays ?? 0),
    tracks: Number(r.tracks ?? 0),
    artists: Number(r.artists ?? 0),
    activeDays: Number(r.active_days ?? 0),
    first: Number(r.first ?? 0),
    library: Number(r.library ?? 0),
    rated: Number(r.rated ?? 0),
    stars: Object.fromEntries((r.stars_loop ?? []).map((s) => [Number(s.stars), Number(s.tracks)])),
    days: (r.days_loop ?? []).map((d) => ({ day: Number(d.day), plays: Number(d.plays) })),
  }
}

export type StatArtist = { id: number; artist: string; plays: number; mixable: boolean }

export async function getStatArtists(range: StatRange, start: number, count: number): Promise<{ total: number; artists: StatArtist[] }> {
  const r = await rpc<{ count?: Num; artists_loop?: { id: Num; artist: string; plays: Num; mixable: Num }[] }>('', [
    'mixdesk',
    'statartists',
    start,
    count,
    `days:${range}`,
  ])
  return {
    total: Number(r.count ?? 0),
    artists: (r.artists_loop ?? []).map((a) => ({ id: Number(a.id), artist: a.artist, plays: Number(a.plays), mixable: Number(a.mixable) === 1 })),
  }
}

/** An album with none of its tracks ever played. */
export type UnplayedAlbum = { id: number; album: string; artist?: string; mixable: boolean; coverid?: string }

/** A random sample, different on every call, and how many there are in all. */
export async function getUnplayedAlbums(count: number): Promise<{ total: number; albums: UnplayedAlbum[] }> {
  const r = await rpc<{ count?: Num; albums_loop?: { id: Num; album: string; artist?: string; mixable: Num; coverid?: string }[] }>('', [
    'mixdesk',
    'statunplayedalbums',
    count,
  ])
  return {
    total: Number(r.count ?? 0),
    albums: (r.albums_loop ?? []).map((a) => ({
      id: Number(a.id),
      album: a.album,
      artist: a.artist || undefined,
      mixable: Number(a.mixable) === 1,
      coverid: a.coverid || undefined,
    })),
  }
}

type StatTrack = { id: Num; title: string; artist?: string; artist_id?: Num | ''; album?: string; album_id?: Num | ''; coverid?: string; mixable: Num }

const statTrack = (t: StatTrack): Track => ({
  id: Number(t.id),
  title: t.title,
  artist: t.artist || undefined,
  artist_id: t.artist_id === '' || t.artist_id == null ? undefined : String(t.artist_id),
  album: t.album || undefined,
  album_id: t.album_id === '' || t.album_id == null ? undefined : String(t.album_id),
  coverid: t.coverid || undefined,
  musicmagic_mixable: Number(t.mixable) === 1 ? '1' : '0',
})

/** A random sample of tracks never played, and how many there are in all. */
export async function getUnplayedTracks(count: number): Promise<{ total: number; tracks: Track[] }> {
  const r = await rpc<{ count?: Num; titles_loop?: StatTrack[] }>('', ['mixdesk', 'statunplayedtracks', count])
  return { total: Number(r.count ?? 0), tracks: (r.titles_loop ?? []).map(statTrack) }
}

/** A loved track that hasn't been played in a while; `last` is epoch seconds, 0 for never. */
export type LapsedTrack = Track & { plays: number; last: number }

export async function getLapsed(start: number, count: number): Promise<{ total: number; tracks: LapsedTrack[] }> {
  const r = await rpc<{ count?: Num; titles_loop?: (StatTrack & { plays: Num; last: Num })[] }>('', ['mixdesk', 'statlapsed', start, count])
  return {
    total: Number(r.count ?? 0),
    tracks: (r.titles_loop ?? []).map((t) => ({ ...statTrack(t), plays: Number(t.plays), last: Number(t.last) })),
  }
}

// --- spouse mode ---------------------------------------------------------------------

/** The server keeps the list, and also leaves these artists out of Don't Stop The Music refills. */
export function hasSpouse(): Promise<boolean> {
  return cached('has spouse', async () => {
    const r = await rpc<{ _can?: number }>('', ['can', 'mixdesk', 'spouse', '?'])
    return r._can === 1
  }).catch(() => false)
}

export async function getSpouse(): Promise<Spouse> {
  const r = await rpc<{ on?: Num; artists_loop?: { id: Num; name: string }[] }>('', ['mixdesk', 'spouse'])
  return { on: Number(r.on) === 1, artists: (r.artists_loop ?? []).map((a) => ({ id: Number(a.id), name: a.name })) }
}

/**
 * Save what changed between two states, artists by name. Sending the whole list
 * back would overwrite the server's with whatever this page last knew, and ids
 * go to other artists when the library is rescanned from scratch.
 */
export async function setSpouse(was: Spouse, next: Spouse) {
  const added = next.artists.filter((a) => !was.artists.some((b) => b.name === a.name))
  const removed = was.artists.filter((a) => !next.artists.some((b) => b.name === a.name))
  if (was.on !== next.on) await rpc('', ['mixdesk', 'setspouse', `on:${next.on ? 1 : 0}`])
  for (const a of added) await rpc('', ['mixdesk', 'setspouse', `add:${a.name}`])
  for (const a of removed) await rpc('', ['mixdesk', 'setspouse', `remove:${a.name}`])
  if (!added.length && !removed.length) return
  // A plugin from before names were sent ignores them without an error (LMS
  // runs the old one until it's restarted), so check that they took.
  const saved = new Set((await getSpouse()).artists.map((a) => a.name))
  if (added.some((a) => !saved.has(a.name)) || removed.some((a) => saved.has(a.name))) throw new Error('not saved')
}

// --- fresh only ----------------------------------------------------------------------

/** Fresh only is kept on the server beside spouse mode; older plugins lack it. */
export function hasFresh(): Promise<boolean> {
  return cached('has fresh', async () => {
    const r = await rpc<{ _can?: number }>('', ['can', 'mixdesk', 'fresh', '?'])
    return r._can === 1
  }).catch(() => false)
}

export async function getFresh(): Promise<Fresh> {
  const r = await rpc<{ on?: Num; max?: Num }>('', ['mixdesk', 'fresh'])
  return { on: Number(r.on) === 1, max: Number(r.max ?? 2) }
}

export const setFresh = (f: Fresh) => rpc('', ['mixdesk', 'setfresh', `on:${f.on ? 1 : 0}`, `max:${f.max}`])

// --- Christmas mode ----------------------------------------------------------------

/** Christmas mode needs the plugin's query, and TrackStat behind it to count the season's plays. */
export function hasChristmas(): Promise<boolean> {
  return cached('has christmas', async () => {
    const r = await rpc<{ _can?: number }>('', ['can', 'mixdesk', 'christmas', '?'])
    return r._can === 1
  }).catch(() => false)
}

export type ChristmasTrack = { id: number; artist: number }

/**
 * The Christmas tracks played fewer than `max` times since `since` (epoch
 * seconds), and how many have had their plays. Spouse mode's artists and
 * 1-star tracks are already left out. Null when the server can't count plays.
 */
export async function getChristmas(since: number, max: number): Promise<{ tracks: ChristmasTrack[]; spent: number } | null> {
  const r = await rpc<{ available?: Num; spent?: Num; tracks_loop?: { id: Num; artist: Num }[] }>('', [
    'mixdesk',
    'christmas',
    `since:${since}`,
    `max:${max}`,
  ])
  if (Number(r.available) !== 1) return null
  return {
    tracks: (r.tracks_loop ?? []).map((t) => ({ id: Number(t.id), artist: Number(t.artist) })),
    spent: Number(r.spent ?? 0),
  }
}

// --- rating ------------------------------------------------------------------------

/** Rating only needs TrackStat; the Stats queries are separate (see hasStats). */
export function hasRating(): Promise<boolean> {
  return cached('has rating', async () => {
    const r = await rpc<{ _can?: number }>('', ['can', 'trackstat', 'setrating', '?'])
    return r._can === 1
  }).catch(() => false)
}

/** 4 stars or better is what Mixdesk and the Stats page call loved. */
export const LOVED_STARS = 4

/** 1 or 2 stars is disliked. The dislike button sets 1. */
export const DISLIKED_STARS = 2

/** TrackStat's rating for a track, 0 to 5 stars. */
export async function getRating(trackId: number): Promise<number> {
  const r = await rpc<{ rating?: Num }>('', ['trackstat', 'getrating', trackId])
  return Number(r.rating ?? 0)
}

/**
 * Mixes leave out tracks TrackStat has at 1 star, the dislike button's rating.
 * This asks once per track; vetMix uses it only when the plugin can't answer in one go.
 */
export async function dropDisliked(tracks: Track[]): Promise<Track[]> {
  if (!tracks.length || !(await hasRating())) return tracks
  const stars = await Promise.all(tracks.map((t) => getRating(t.id).catch(() => 0)))
  return tracks.filter((_, i) => stars[i] !== 1)
}

export const setRating =(p: string, trackId: number, stars: number) => rpc(p, ['trackstat', 'setrating', trackId, stars])

// --- Live recordings (Relisten) -----------------------------------------------------

// The Relisten plugin answers these itself, in the format and sample rate the
// server is set to play, so nothing here needs to know about either.

export type LiveArtist = { slug: string; name: string; shows: number; recordings: number; featured: boolean; favorite: boolean }
export type LiveYear = { year: string; shows: number; rating: number }
export type LiveShow = {
  date: string
  venue: string
  location: string
  sbd: boolean
  sources: number
  rating: number
  /** Set only for shows listed across artists (this day in history). */
  artist?: string
  name?: string
}
export type LiveSource = { id: string; kind: 'SBD' | 'AUD'; rating: number; reviews: number; duration: number; format: 'flac24' | 'flac16' | 'mp3'; notes: string }
export type LiveTrack = { title: string; duration: number; set: string }
export type LiveTracks = { source: string; format: LiveSource['format']; limited: boolean; tracks: LiveTrack[] }
/** What to queue: a show, and a recording of it if not the best. */
export type LiveTarget = { slug: string; name: string; date: string; source?: string }

type Loop<K extends string, T> = { error?: string } & { [P in K]?: T[] }

async function live<T extends { error?: string }>(cmd: (string | number)[]): Promise<T> {
  const r = await rpc<T>('', ['relisten', ...cmd])
  if (r.error) throw new Error(r.error)
  return r
}

/** Needs a plugin new enough to answer every query below. */
export function hasLive(): Promise<boolean> {
  return cached('has live', async () => {
    const r = await rpc<{ _can?: number }>('', ['can', 'relisten', 'enqueue', '?'])
    return r._can === 1
  }).catch(() => false)
}

export async function getLiveFavorites(): Promise<{ slug: string; name: string }[]> {
  const r = await live<Loop<'favorites_loop', { slug: string; name: string }>>(['favorites'])
  return r.favorites_loop ?? []
}

export const setLiveFavorite = (slug: string, name: string, on: boolean) =>
  rpc('', ['relisten', 'setfavorite', `slug:${slug}`, `name:${name}`, `on:${on ? 1 : 0}`])

type RawArtist = Omit<LiveArtist, 'featured' | 'favorite'> & { featured: Num; favorite: Num }

export function getLiveArtists(): Promise<LiveArtist[]> {
  return cached('live artists', async () => {
    const r = await live<Loop<'artists_loop', RawArtist>>(['artists'])
    return (r.artists_loop ?? []).map((a) => ({ ...a, shows: Number(a.shows), recordings: Number(a.recordings), featured: Number(a.featured) === 1, favorite: Number(a.favorite) === 1 }))
  })
}

export async function getLiveYears(slug: string): Promise<LiveYear[]> {
  const r = await live<Loop<'years_loop', Record<keyof LiveYear, Num>>>(['years', `artist:${slug}`])
  return (r.years_loop ?? []).map((y) => ({ year: String(y.year), shows: Number(y.shows), rating: Number(y.rating) }))
}

type RawShow = Record<'date' | 'venue' | 'location', string> & Record<'sbd' | 'sources' | 'rating', Num> & { artist?: string; name?: string }

function toShows(r: Loop<'shows_loop', RawShow>): LiveShow[] {
  return (r.shows_loop ?? []).map((s) => ({
    date: String(s.date),
    venue: s.venue,
    location: s.location,
    sbd: Number(s.sbd) === 1,
    sources: Number(s.sources),
    rating: Number(s.rating),
    artist: s.artist,
    name: s.name,
  }))
}

export async function getLiveShows(slug: string, filter: { year: string } | { list: 'top' | 'today' }): Promise<LiveShow[]> {
  const f = 'year' in filter ? `year:${filter.year}` : `list:${filter.list}`
  return toShows(await live<Loop<'shows_loop', RawShow>>(['shows', `artist:${slug}`, f]))
}

/** Every artist's shows on this day in history. The list is long, and today's date doesn't change in a session. */
export function getLiveToday(): Promise<LiveShow[]> {
  const day = new Date().toDateString()
  return cached(`live today ${day}`, async () => toShows(await live<Loop<'shows_loop', RawShow>>(['shows', 'list:today'])))
}

export async function getLiveSources(slug: string, date: string): Promise<{ venue: string; location: string; sources: LiveSource[] }> {
  type Raw = Record<'id' | 'kind' | 'format' | 'notes', string> & Record<'rating' | 'reviews' | 'duration', Num>
  const r = await live<Loop<'sources_loop', Raw> & { venue?: string; location?: string }>(['sources', `artist:${slug}`, `date:${date}`])
  return {
    venue: r.venue ?? '',
    location: r.location ?? '',
    sources: (r.sources_loop ?? []).map((s) => ({
      id: s.id,
      kind: s.kind as LiveSource['kind'],
      rating: Number(s.rating),
      reviews: Number(s.reviews),
      duration: Number(s.duration),
      format: s.format as LiveSource['format'],
      notes: s.notes,
    })),
  }
}

export async function getLiveTracks(t: LiveTarget): Promise<LiveTracks> {
  type Raw = { title: string; duration: Num; set: string }
  const r = await live<Loop<'tracks_loop', Raw> & { source?: string; format?: string; limited?: Num }>([
    'tracks',
    `artist:${t.slug}`,
    `date:${t.date}`,
    ...(t.source ? [`source:${t.source}`] : []),
  ])
  return {
    source: r.source ?? '',
    format: (r.format ?? 'mp3') as LiveSource['format'],
    limited: Number(r.limited) === 1,
    tracks: (r.tracks_loop ?? []).map((x) => ({ title: x.title, duration: Number(x.duration), set: x.set })),
  }
}

/** The plugin asks archive.org about the show first, so this can take a few seconds. */
export const addLive = (p: string, t: LiveTarget, mode: AddMode) =>
  rpc(
    p,
    ['relisten', 'enqueue', `artist:${t.slug}`, `date:${t.date}`, `name:${t.name}`, `cmd:${mode}`, ...(t.source ? [`source:${t.source}`] : [])],
    45000,
  ).then((r) => {
    if ((r as { error?: string }).error) throw new Error((r as { error: string }).error)
    return r
  })
