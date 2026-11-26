import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import * as lms from './lms'
import type { Album, AlbumSort, Seed, Track } from './lms'
import { href, type Route } from './router'
import { useLoad } from './useLoad'
import { TrackRow } from './RunningOrder'
import { Cover, Icon } from './ui'
import { fmtDuration } from './format'

export type LibraryActions = {
  onMix: (seed: Seed) => void
  onAlbum: (album: Album, mode: lms.AddMode) => void
  onTrack: (track: Track, mode: 'insert' | 'add') => void
}

type Props = LibraryActions & { route: Route }

// Album tiles appear on most pages; this saves threading the actions through each.
const Actions = createContext<LibraryActions | null>(null)

export function Library(props: Props) {
  const { route } = props
  // Each page owns its scroll position; start new pages at the top.
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    ref.current?.scrollTo(0, 0)
  }, [route])
  return (
    <section className="library" ref={ref} aria-label="Library">
      <Actions.Provider value={props}>
        <Page {...props} />
      </Actions.Provider>
    </section>
  )
}

function Page(props: Props) {
  const { route } = props
  switch (route.page) {
    case 'artists':
      return <ArtistIndex />
    case 'artist':
      return <ArtistPage {...props} id={route.id} name={route.name} />
    case 'albums':
      return <AllAlbums />
    case 'album':
      return <AlbumPage {...props} id={route.id} />
    case 'genres':
      return <GenreIndex />
    case 'genre':
      return <GenrePage {...props} id={route.id} name={route.name} />
    case 'genreartist':
      return <GenreArtistPage {...props} genre={route.genre} genreName={route.genreName} id={route.id} name={route.name} />
    case 'years':
      return <YearIndex />
    case 'year':
      return <YearPage year={route.year} />
    case 'new':
      return <NewMusic />
    default:
      return <LibraryHome />
  }
}

// --- plumbing ------------------------------------------------------------------

export function PageHead(props: { up?: Route; upLabel?: string; title: ReactNode; meta?: ReactNode; children?: ReactNode }) {
  return (
    <header className="page-head">
      {props.up && (
        <a className="page-up" href={href(props.up)}>
          {props.upLabel}
        </a>
      )}
      <h2 className="page-title">{props.title}</h2>
      {props.meta && <p className="page-meta">{props.meta}</p>}
      {props.children && <div className="page-actions">{props.children}</div>}
    </header>
  )
}

export function Status({ error, loading, empty }: { error?: string; loading: boolean; empty?: boolean }) {
  if (error) return <p className="page-note is-error">Lyrion didn't answer: {error}</p>
  if (loading) return <p className="page-note">Loading…</p>
  if (empty) return <p className="page-note">Nothing here.</p>
  return null
}

const n = (x: number) => x.toLocaleString()

// --- album grid ------------------------------------------------------------------

type AlbumGridProps = { albums: Album[]; show?: 'artist' | 'year' | 'both'; row?: boolean; ref?: Ref<HTMLUListElement> }

/** A wrapping grid, or with `row` a single line that scrolls sideways. */
function AlbumGrid({ albums, show = 'artist', row, ref }: AlbumGridProps) {
  return (
    <ul ref={ref} className={row ? 'album-grid album-row' : 'album-grid'}>
      {albums.map((a) => (
        <Tile key={a.id} album={a} show={show} />
      ))}
    </ul>
  )
}

/**
 * A cover with small round Mix, Play and Add buttons over it on hover.
 * Whether MusicIP can mix the album costs a request, so it's only asked
 * once the pointer (or focus) arrives.
 */
function Tile({ album: a, show }: { album: Album; show: AlbumGridProps['show'] }) {
  const actions = useContext(Actions)
  const [mixable, setMixable] = useState(false)
  const check = () => {
    if (actions && !mixable) lms.canMix('album', a.id).then(setMixable, () => {})
  }
  return (
    <li className="tile" onPointerEnter={check} onFocus={check}>
      {actions && <TileActions album={a} actions={actions} mixable={mixable} />}
      <a href={href({ page: 'album', id: String(a.id) })}>
        <Cover className="tile-cover" src={lms.coverUrl(a.artwork_track_id, 300)} name={a.album} />
        <span className="tile-title">{a.album}</span>
        <span className="tile-sub">
          {show !== 'year' && a.artist}
          {show === 'both' && a.year ? ', ' : ''}
          {show !== 'artist' && a.year ? a.year : ''}
        </span>
      </a>
    </li>
  )
}

function TileActions({ album, actions, mixable }: { album: Album; actions: LibraryActions; mixable: boolean }) {
  return (
    <div className="tile-actions">
      {mixable && (
        <button
          className="tile-btn"
          title="Mix from this album"
          aria-label={`Mix from ${album.album}`}
          onClick={() => actions.onMix({ kind: 'album', id: album.id, label: album.album })}
        >
          <Icon name="mix" size={14} />
        </button>
      )}
      <button className="tile-btn" title="Play" aria-label={`Play ${album.album}`} onClick={() => actions.onAlbum(album, 'load')}>
        <Icon name="play" size={14} />
      </button>
      <button className="tile-btn" title="Add to end" aria-label={`Add ${album.album} to the end`} onClick={() => actions.onAlbum(album, 'add')}>
        <Icon name="add" size={14} />
      </button>
    </div>
  )
}

// --- home --------------------------------------------------------------------------

function LibraryHome() {
  const totals = useLoad(() => lms.getTotals(), [])
  const artists = useLoad(() => lms.getAlbumArtists(), [])
  const genres = useLoad(() => lms.getGenres(), [])
  const years = useLoad(() => lms.getYears(), [])
  const fresh = useLoad(() => lms.getAlbums([], 'new', 40), [])
  const freshRow = useRef<HTMLUListElement>(null)
  // A mouse wheel only scrolls vertically, so the row gets buttons too.
  const page = (dir: 1 | -1) => {
    const el = freshRow.current
    if (el) el.scrollBy({ left: dir * el.clientWidth * 0.85, behavior: 'smooth' })
  }
  const [shuffle, setShuffle] = useState(0)
  const random = useLoad(() => lms.getAlbums([], 'random', 12), [shuffle])

  // Ignore mistagged years like "97" when showing the span.
  const realYears = years.data?.filter((y) => y >= 1000) ?? []
  const yearSpan = realYears.length ? `${Math.min(...realYears)} to ${Math.max(...realYears)}` : ''
  const index: { route: Route; label: string; count?: string }[] = [
    { route: { page: 'artists' }, label: 'Artists', count: artists.data && n(artists.data.length) },
    { route: { page: 'albums' }, label: 'Albums', count: totals.data && n(totals.data.albums) },
    { route: { page: 'genres' }, label: 'Genres', count: genres.data && n(genres.data.length) },
    { route: { page: 'years' }, label: 'Years', count: yearSpan },
  ]

  return (
    <>
      <nav className="lib-index" aria-label="Browse by">
        {index.map((i) => (
          <a key={i.label} href={href(i.route)}>
            <span className="lib-index-label">{i.label}</span>
            <span className="lib-index-count">{i.count ?? ' '}</span>
          </a>
        ))}
      </nav>

      <section className="shelf">
        <header className="shelf-head">
          <h2>New music</h2>
          <div className="shelf-actions">
            <button className="icon-btn shelf-page" onClick={() => page(-1)} aria-label="Scroll back">
              <Icon name="left" />
            </button>
            <button className="icon-btn shelf-page" onClick={() => page(1)} aria-label="Scroll on">
              <Icon name="right" />
            </button>
            <a className="text-btn" href={href({ page: 'new' })}>
              See all
            </a>
          </div>
        </header>
        <Status {...fresh} />
        {fresh.data && <AlbumGrid ref={freshRow} albums={fresh.data} row />}
      </section>

      <section className="shelf">
        <header className="shelf-head">
          <h2>Something different</h2>
          <button className="text-btn" onClick={() => setShuffle((s) => s + 1)}>
            <Icon name="reroll" size={18} /> Shuffle
          </button>
        </header>
        <Status {...random} />
        {random.data && <AlbumGrid albums={random.data} show="both" />}
      </section>

      <LiveShelf />
    </>
  )
}

/**
 * Live recordings from Relisten, a link to its pages and what's pinned there:
 * favorite artists, and their shows from this day in other years. Left out
 * entirely when the server has no Relisten plugin.
 */
function LiveShelf() {
  const available = useLoad(() => lms.hasLive(), [])
  const favorites = useLoad(() => (available.data ? lms.getLiveFavorites() : Promise.resolve([])), [available.data])
  // The day's list is long, so only a favorite's shows are shown here.
  const today = useLoad(
    () => (favorites.data?.length ? lms.getLiveToday() : Promise.resolve([])),
    [favorites.data?.length],
  )
  if (!available.data) return null

  const pinned = new Set((favorites.data ?? []).map((f) => f.slug))
  const shows = (today.data ?? []).filter((s) => s.artist && pinned.has(s.artist)).slice(0, 6)

  return (
    <section className="shelf live-shelf">
      <header className="shelf-head">
        <h2>Live recordings</h2>
        <a className="text-btn" href={href({ page: 'live' })}>
          Browse
        </a>
      </header>
      {favorites.data && favorites.data.length > 0 ? (
        <ul className="chips">
          {favorites.data.map((f) => (
            <li key={f.slug}>
              <a className="chip" href={href({ page: 'liveartist', slug: f.slug, name: f.name })}>
                {f.name}
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="page-note">
          Shows from Relisten. <a href={href({ page: 'liveartists' })}>Find an artist</a> and favorite them to keep them here.
        </p>
      )}
      {shows.length > 0 && (
        <>
          <h3 className="shelf-sub">On this day</h3>
          <ul className="live-list">
            {shows.map((s) => (
              <li key={s.artist + s.date}>
                <a href={href({ page: 'liveshow', slug: s.artist!, date: s.date, name: s.name ?? '' })}>
                  <span className="live-when">{s.date}</span>
                  <span className="live-what">{s.name}</span>
                  <span className="live-where">{[s.venue, s.location].filter(Boolean).join(', ')}</span>
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

// --- indexes -------------------------------------------------------------------------

export type IndexItem = { key: string | number; label: string; textkey?: string; route: Route }

/** A book-style index: names in columns under their initial, with a filter box. */
export function BookIndex({ items, noun }: { items: IndexItem[]; noun: string }) {
  const [filter, setFilter] = useState('')
  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase()
    const out = new Map<string, IndexItem[]>()
    for (const it of items) {
      if (q && !it.label.toLowerCase().includes(q)) continue
      const k = /^[A-Z]$/i.test(it.textkey ?? '') ? it.textkey!.toUpperCase() : '#'
      if (!out.has(k)) out.set(k, [])
      out.get(k)!.push(it)
    }
    return [...out.entries()]
  }, [items, filter])

  return (
    <>
      <div className="index-tools">
        <input
          className="index-filter"
          placeholder={`Filter ${n(items.length)} ${noun}`}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          aria-label={`Filter ${noun}`}
        />
        <nav className="index-letters" aria-label="Jump to letter">
          {groups.map(([k]) => (
            <a key={k} href={`#idx-${k}`} onClick={(e) => (e.preventDefault(), document.getElementById(`idx-${k}`)?.scrollIntoView())}>
              {k}
            </a>
          ))}
        </nav>
      </div>
      {!groups.length && <p className="page-note">No {noun} match “{filter.trim()}”.</p>}
      <div className="book-index">
        {groups.map(([k, list]) => (
          <section key={k} id={`idx-${k}`} className="index-group">
            <h3 className="index-letter">{k}</h3>
            <ul>
              {list.map((it) => (
                <li key={it.key}>
                  <a href={href(it.route)}>{it.label}</a>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  )
}

function ArtistIndex() {
  const s = useLoad(() => lms.getAlbumArtists(), [])
  const items = useMemo(
    () =>
      (s.data ?? []).map((a) => ({
        key: a.id,
        label: a.artist,
        textkey: a.textkey,
        route: { page: 'artist', id: String(a.id), name: a.artist } as Route,
      })),
    [s.data],
  )
  return (
    <>
      <PageHead up={{ page: 'library' }} upLabel="Library" title="Artists" />
      <Status {...s} />
      {s.data && <BookIndex items={items} noun="artists" />}
    </>
  )
}

function GenreIndex() {
  const s = useLoad(() => lms.getGenres(), [])
  const items = useMemo(
    () =>
      (s.data ?? []).map((g) => ({
        key: g.id,
        label: g.genre,
        textkey: g.textkey,
        route: { page: 'genre', id: String(g.id), name: g.genre } as Route,
      })),
    [s.data],
  )
  return (
    <>
      <PageHead up={{ page: 'library' }} upLabel="Library" title="Genres" />
      <Status {...s} />
      {s.data && <BookIndex items={items} noun="genres" />}
    </>
  )
}

function YearIndex() {
  const s = useLoad(() => lms.getYears(), [])
  const decades = useMemo(() => {
    const out = new Map<number, number[]>()
    for (const y of [...(s.data ?? [])].sort((a, b) => a - b)) {
      const d = Math.floor(y / 10) * 10
      if (!out.has(d)) out.set(d, [])
      out.get(d)!.push(y)
    }
    return [...out.entries()].reverse()
  }, [s.data])
  return (
    <>
      <PageHead up={{ page: 'library' }} upLabel="Library" title="Years" />
      <Status {...s} />
      <div className="decades">
        {decades.map(([d, ys]) => (
          <section key={d} className="decade">
            <h3 className="decade-label">{d}s</h3>
            <ul className="decade-years">
              {ys.map((y) => (
                <li key={y}>
                  <a href={href({ page: 'year', year: String(y) })}>{y}</a>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  )
}

// --- album lists -----------------------------------------------------------------------

/** Renders only once LMS confirms MusicIP can mix this, so a dead button never appears. */
function MixButton(props: { kind: 'album' | 'artist' | 'genre'; id: string | number; label: string; onMix: (s: Seed) => void; text: string }) {
  const ok = useLoad(() => lms.canMix(props.kind, props.id), [props.kind, props.id])
  if (!ok.data) return null
  return (
    <button className="primary-btn" onClick={() => props.onMix({ kind: props.kind, id: props.id, label: props.label })}>
      <Icon name="mix" size={18} /> {props.text}
    </button>
  )
}

function ArtistPage(props: Props & { id: string; name: string }) {
  const s = useLoad(() => lms.getAlbums([`artist_id:${props.id}`], 'yearalbum'), [props.id])
  return (
    <>
      <PageHead
        up={{ page: 'artists' }}
        upLabel="Artists"
        title={props.name}
        meta={s.data && `${s.data.length} ${s.data.length === 1 ? 'album' : 'albums'}`}
      >
        <MixButton kind="artist" id={props.id} label={props.name} onMix={props.onMix} text={`Mix from ${props.name}`} />
      </PageHead>
      <Status {...s} empty={s.data?.length === 0} />
      {s.data && <AlbumGrid albums={s.data} show="year" />}
    </>
  )
}

function GenrePage(props: Props & { id: string; name: string }) {
  const s = useLoad(() => lms.getGenreArtists(props.id), [props.id])
  const items = useMemo(
    () =>
      (s.data ?? []).map((a) => ({
        key: a.id,
        label: a.artist,
        textkey: a.textkey,
        route: { page: 'genreartist', genre: props.id, genreName: props.name, id: String(a.id), name: a.artist } as Route,
      })),
    [s.data, props.id, props.name],
  )
  return (
    <>
      <PageHead
        up={{ page: 'genres' }}
        upLabel="Genres"
        title={props.name}
        meta={s.data && `${n(s.data.length)} ${s.data.length === 1 ? 'artist' : 'artists'}`}
      >
        <MixButton kind="genre" id={props.id} label={props.name} onMix={props.onMix} text={`Mix from ${props.name}`} />
      </PageHead>
      <Status {...s} empty={s.data?.length === 0} />
      {s.data && <BookIndex items={items} noun="artists" />}
    </>
  )
}

function GenreArtistPage(props: Props & { genre: string; genreName: string; id: string; name: string }) {
  const s = useLoad(() => lms.getAlbums([`genre_id:${props.genre}`, `artist_id:${props.id}`], 'yearalbum'), [props.genre, props.id])
  return (
    <>
      <PageHead
        up={{ page: 'genre', id: props.genre, name: props.genreName }}
        upLabel={props.genreName}
        title={props.name}
        meta={s.data && `${n(s.data.length)} ${s.data.length === 1 ? 'album' : 'albums'} in ${props.genreName}`}
      >
        <MixButton kind="artist" id={props.id} label={props.name} onMix={props.onMix} text={`Mix from ${props.name}`} />
      </PageHead>
      <Status {...s} empty={s.data?.length === 0} />
      {s.data && <AlbumGrid albums={s.data} show="year" />}
    </>
  )
}

function YearPage({ year }: { year: string }) {
  const s = useLoad(() => lms.getAlbums([`year:${year}`], 'artflow'), [year])
  return (
    <>
      <PageHead up={{ page: 'years' }} upLabel="Years" title={year} meta={s.data && `${n(s.data.length)} albums`} />
      <Status {...s} empty={s.data?.length === 0} />
      {s.data && <AlbumGrid albums={s.data} />}
    </>
  )
}

function NewMusic() {
  const s = useLoad(() => lms.getAlbums([], 'new', 100), [])
  return (
    <>
      <PageHead up={{ page: 'library' }} upLabel="Library" title="New music" meta="The 100 most recently added albums" />
      <Status {...s} />
      {s.data && <AlbumGrid albums={s.data} />}
    </>
  )
}

const SORTS: { value: AlbumSort; label: string }[] = [
  { value: 'artflow', label: 'Artist' },
  { value: 'album', label: 'Title' },
  { value: 'yearalbum', label: 'Year' },
]

function AllAlbums() {
  const [sort, setSort] = useState<AlbumSort>('artflow')
  const s = useLoad(() => lms.getAlbums([], sort), [sort])
  return (
    <>
      <PageHead up={{ page: 'library' }} upLabel="Library" title="Albums" meta={s.data && `${n(s.data.length)} albums`}>
        <div className="segmented" role="group" aria-label="Sort by">
          {SORTS.map((o) => (
            <button key={o.value} aria-pressed={sort === o.value} onClick={() => setSort(o.value)}>
              {o.label}
            </button>
          ))}
        </div>
      </PageHead>
      <Status {...s} />
      {s.data && <AlbumGrid albums={s.data} show={sort === 'yearalbum' ? 'both' : 'artist'} />}
    </>
  )
}

// --- album ---------------------------------------------------------------------------------

function AlbumPage(props: Props & { id: string }) {
  const album = useLoad(() => lms.getAlbum(props.id), [props.id])
  const tracks = useLoad(() => lms.getAlbumTracks(props.id), [props.id])
  const [sel, setSel] = useState<number | null>(null)
  const a = album.data
  const list = tracks.data ?? []
  const total = list.reduce((s, t) => s + (t.duration ?? 0), 0)
  const discs = new Set(list.map((t) => t.disc ?? '1'))
  const multiDisc = discs.size > 1

  return (
    <>
      <Status error={album.error ?? tracks.error} loading={album.loading && !a} />
      {a && (
        <header className="album-head">
          <Cover className="album-cover" src={lms.coverUrl(a.artwork_track_id, 600)} name={a.album} full />
          <div className="album-info">
            <h2 className="page-title">{a.album}</h2>
            <p className="album-by">
              {a.artist_id ? (
                <a href={href({ page: 'artist', id: String(a.artist_id), name: a.artist ?? '' })}>{a.artist}</a>
              ) : (
                a.artist
              )}
              {a.year ? (
                <a className="album-year" href={href({ page: 'year', year: String(a.year) })}>
                  {a.year}
                </a>
              ) : null}
            </p>
            <p className="page-meta">
              {list.length} {list.length === 1 ? 'track' : 'tracks'}, {fmtDuration(total)}
            </p>
            <div className="page-actions">
              <MixButton kind="album" id={a.id} label={a.album} onMix={props.onMix} text="Mix from this album" />
              <button className="text-btn" onClick={() => props.onAlbum(a, 'load')}>
                <Icon name="play" size={18} /> Play
              </button>
              <button className="text-btn" onClick={() => props.onAlbum(a, 'insert')}>
                Play next
              </button>
              <button className="text-btn" onClick={() => props.onAlbum(a, 'add')}>
                Add to end
              </button>
            </div>
          </div>
        </header>
      )}
      <ol className="rows album-tracks">
        {list.map((t, i) => {
          const showDisc = multiDisc && (i === 0 || list[i - 1].disc !== t.disc)
          const mix = lms.isMixable(t) ? () => props.onMix({ kind: 'track', id: t.id, label: t.title }) : undefined
          return (
            <FragmentRow key={t.id} heading={showDisc ? `Disc ${t.disc ?? 1}` : undefined}>
              <TrackRow
                track={t}
                lead={<span className="row-num">{t.tracknum || ''}</span>}
                sub={t.artist && t.artist !== a?.artist ? t.artist : undefined}
                selected={sel === i}
                onSelect={() => setSel(i)}
                onActivate={mix}
                actions={[
                  ...(mix ? [{ icon: 'mix', label: 'Mix from this', run: mix } as const] : []),
                  { icon: 'playNext', label: 'Play next', run: () => props.onTrack(t, 'insert') },
                  { icon: 'add', label: 'Add to end', run: () => props.onTrack(t, 'add') },
                ]}
              />
            </FragmentRow>
          )
        })}
      </ol>
    </>
  )
}

function FragmentRow({ heading, children }: { heading?: string; children: ReactNode }) {
  return (
    <>
      {heading && <li className="disc-heading">{heading}</li>}
      {children}
    </>
  )
}
