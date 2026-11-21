import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as lms from './lms'
import type { AddMode, LiveShow, LiveSource, LiveTarget, Track } from './lms'
import { href, type Route } from './router'
import { useLoad } from './useLoad'
import { BookIndex, PageHead, Status } from './Library'
import { TrackRow } from './RunningOrder'
import { Icon } from './ui'
import { fmtDuration } from './format'

// Live recordings from Relisten. The server's Relisten plugin does the finding,
// picks the best recording of a show and the format to stream, and queues it;
// these pages only ask and show.

type Props = { route: Route; onLive: (target: LiveTarget, mode: AddMode) => void }

const FORMAT: Record<LiveSource['format'], string> = { flac24: 'FLAC 24-bit', flac16: 'FLAC 16-bit', mp3: 'MP3' }

export function Live({ route, onLive }: Props) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    ref.current?.scrollTo(0, 0)
  }, [route])
  const available = useLoad(() => lms.hasLive(), [])
  return (
    <section className="library" ref={ref} aria-label="Live recordings">
      {available.data === false ? (
        <>
          <PageHead up={{ page: 'library' }} upLabel="Library" title="Live recordings" />
          <p className="page-note">This server doesn't have the Relisten plugin, or it's too old to browse from here.</p>
        </>
      ) : available.data ? (
        <Page route={route} onLive={onLive} />
      ) : null}
    </section>
  )
}

function Page({ route, onLive }: Props) {
  switch (route.page) {
    case 'liveartists':
      return <LiveArtists />
    case 'liveartist':
      return <LiveArtist slug={route.slug} name={route.name} onLive={onLive} />
    case 'liveyear':
      return <LiveYear slug={route.slug} year={route.year} name={route.name} onLive={onLive} />
    case 'liveshow':
      return <LiveShowPage slug={route.slug} date={route.date} name={route.name} onLive={onLive} />
    default:
      return <LiveHome onLive={onLive} />
  }
}

// --- lists -------------------------------------------------------------------------

/** Shows, one a row, with Play, Play next and Add to end on each. */
function ShowList(props: { shows: LiveShow[]; slug?: string; name?: string; onLive: Props['onLive'] }) {
  const { onLive } = props
  return (
    <ul className="live-shows">
      {props.shows.map((s) => {
        const slug = s.artist ?? props.slug ?? ''
        const name = s.name ?? props.name ?? ''
        const target: LiveTarget = { slug, name, date: s.date }
        const where = [s.venue, s.location].filter(Boolean).join(', ')
        return (
          <li key={slug + s.date} className="live-show">
            <a href={href({ page: 'liveshow', slug, date: s.date, name })}>
              <span className="live-when">{s.date}</span>
              <span className="live-what">{s.name ?? where}</span>
              <span className="live-where">{s.name ? where : ''}</span>
              <span className="live-badges">
                {s.sbd && <b title="At least one soundboard recording">SBD</b>}
                {s.sources > 1 && <span>{s.sources} recordings</span>}
                {s.rating > 0 && <span title="Average rating out of 10">{s.rating.toFixed(1)}</span>}
              </span>
            </a>
            <div className="live-acts">
              <button className="icon-btn" title="Play now" aria-label={`Play ${name} ${s.date}`} onClick={() => onLive(target, 'load')}>
                <Icon name="play" size={18} />
              </button>
              <button className="icon-btn" title="Play next" aria-label={`Play ${name} ${s.date} next`} onClick={() => onLive(target, 'insert')}>
                <Icon name="playNext" size={18} />
              </button>
              <button className="icon-btn" title="Add to end" aria-label={`Add ${name} ${s.date} to the end`} onClick={() => onLive(target, 'add')}>
                <Icon name="add" size={18} />
              </button>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

function Chips({ items }: { items: { key: string; label: string; to: Route; note?: string }[] }) {
  return (
    <ul className="chips">
      {items.map((i) => (
        <li key={i.key}>
          <a className="chip" href={href(i.to)}>
            {i.label}
            {i.note && <small>{i.note}</small>}
          </a>
        </li>
      ))}
    </ul>
  )
}

// --- pages -------------------------------------------------------------------------

function LiveHome({ onLive }: { onLive: Props['onLive'] }) {
  const favorites = useLoad(() => lms.getLiveFavorites(), [])
  const artists = useLoad(() => lms.getLiveArtists(), [])
  const today = useLoad(() => lms.getLiveToday(), [])

  const pinned = new Set((favorites.data ?? []).map((f) => f.slug))
  // Favorites' shows first, then the best rated of the rest.
  const shows = [...(today.data ?? [])]
    .sort((a, b) => Number(pinned.has(b.artist ?? '')) - Number(pinned.has(a.artist ?? '')) || b.rating - a.rating)
    .slice(0, 24)
  const featured = (artists.data ?? []).filter((a) => a.featured)

  return (
    <>
      <PageHead
        up={{ page: 'library' }}
        upLabel="Library"
        title="Live recordings"
        meta="Concerts from the Live Music Archive and others, through Relisten"
      />

      <section className="shelf">
        <header className="shelf-head">
          <h2>Favorites</h2>
          <a className="text-btn" href={href({ page: 'liveartists' })}>
            All artists{artists.data ? ` (${artists.data.length})` : ''}
          </a>
        </header>
        <Status error={favorites.error} loading={favorites.loading && !favorites.data} />
        {favorites.data &&
          (favorites.data.length ? (
            <Chips items={favorites.data.map((f) => ({ key: f.slug, label: f.name, to: { page: 'liveartist', slug: f.slug, name: f.name } }))} />
          ) : (
            <p className="page-note">Open an artist and choose “Add to favorites” to keep them here.</p>
          ))}
      </section>

      <section className="shelf">
        <header className="shelf-head">
          <h2>On this day</h2>
        </header>
        <Status error={today.error} loading={today.loading && !today.data} empty={today.data?.length === 0} />
        {shows.length > 0 && <ShowList shows={shows} onLive={onLive} />}
      </section>

      {featured.length > 0 && (
        <section className="shelf">
          <header className="shelf-head">
            <h2>Featured artists</h2>
          </header>
          <Chips
            items={featured.map((a) => ({
              key: a.slug,
              label: a.name,
              to: { page: 'liveartist', slug: a.slug, name: a.name },
              note: a.shows.toLocaleString(),
            }))}
          />
        </section>
      )}
    </>
  )
}

function LiveArtists() {
  const s = useLoad(() => lms.getLiveArtists(), [])
  const items = useMemo(
    () =>
      (s.data ?? []).map((a) => ({
        key: a.slug,
        label: a.name,
        textkey: a.name.replace(/^(the|a|an)\s+/i, '').charAt(0),
        route: { page: 'liveartist', slug: a.slug, name: a.name } as Route,
      })),
    [s.data],
  )
  return (
    <>
      <PageHead up={{ page: 'live' }} upLabel="Live recordings" title="Artists" />
      <Status {...s} />
      {s.data && <BookIndex items={items} noun="artists" />}
    </>
  )
}

function LiveArtist({ slug, name, onLive }: { slug: string; name: string; onLive: Props['onLive'] }) {
  const [tick, setTick] = useState(0)
  const years = useLoad(() => lms.getLiveYears(slug), [slug])
  const top = useLoad(() => lms.getLiveShows(slug, { list: 'top' }), [slug])
  const favorites = useLoad(() => lms.getLiveFavorites(), [slug, tick])
  const artist = useLoad(() => lms.getLiveArtists().then((all) => all.find((a) => a.slug === slug)), [slug])
  const isFavorite = favorites.data?.some((f) => f.slug === slug)

  const toggle = async () => {
    await lms.setLiveFavorite(slug, name, !isFavorite).catch(() => {})
    setTick((t) => t + 1)
  }

  const a = artist.data
  return (
    <>
      <PageHead
        up={{ page: 'live' }}
        upLabel="Live recordings"
        title={name}
        meta={a && `${a.shows.toLocaleString()} shows, ${a.recordings.toLocaleString()} recordings`}
      >
        {favorites.data && (
          <button className="text-btn" onClick={toggle} aria-pressed={isFavorite}>
            <Icon name="star" size={18} /> {isFavorite ? 'Remove from favorites' : 'Add to favorites'}
          </button>
        )}
      </PageHead>

      <section className="shelf">
        <header className="shelf-head">
          <h2>By year</h2>
        </header>
        <Status {...years} empty={years.data?.length === 0} />
        {years.data && (
          <Chips
            items={years.data.map((y) => ({
              key: y.year,
              label: y.year,
              to: { page: 'liveyear', slug, year: y.year, name },
              note: String(y.shows),
            }))}
          />
        )}
      </section>

      <section className="shelf">
        <header className="shelf-head">
          <h2>Top rated</h2>
        </header>
        <Status {...top} empty={top.data?.length === 0} />
        {top.data && <ShowList shows={top.data.slice(0, 10)} slug={slug} name={name} onLive={onLive} />}
      </section>
    </>
  )
}

function LiveYear({ slug, year, name, onLive }: { slug: string; year: string; name: string; onLive: Props['onLive'] }) {
  const s = useLoad(() => lms.getLiveShows(slug, { year }), [slug, year])
  return (
    <>
      <PageHead
        up={{ page: 'liveartist', slug, name }}
        upLabel={name}
        title={year}
        meta={s.data && `${name}, ${s.data.length} ${s.data.length === 1 ? 'show' : 'shows'}`}
      />
      <Status {...s} empty={s.data?.length === 0} />
      {s.data && <ShowList shows={s.data} slug={slug} name={name} onLive={onLive} />}
    </>
  )
}

function LiveShowPage({ slug, date, name, onLive }: { slug: string; date: string; name: string; onLive: Props['onLive'] }) {
  const info = useLoad(() => lms.getLiveSources(slug, date), [slug, date])
  // Which recording is picked; none means the best, which the plugin chooses.
  // A pick belongs to the show it was made on, so moving to another show drops it.
  const [picked, setPicked] = useState<{ show: string; id: string }>()
  const pick = picked?.show === slug + date ? picked.id : undefined
  const setPick = (id: string) => setPicked({ show: slug + date, id })
  const tracks = useLoad(() => lms.getLiveTracks({ slug, name, date, source: pick }), [slug, date, pick])

  const sources = info.data?.sources ?? []
  const playing = pick ?? tracks.data?.source
  const target: LiveTarget = { slug, name, date, source: pick }
  const list = tracks.data?.tracks ?? []
  const total = list.reduce((s, t) => s + t.duration, 0)
  const sets = new Set(list.map((t) => t.set))
  const where = [info.data?.venue, info.data?.location].filter(Boolean).join(', ')

  return (
    <>
      <PageHead
        up={{ page: 'liveyear', slug, year: date.slice(0, 4), name }}
        upLabel={`${name} ${date.slice(0, 4)}`}
        title={date}
        meta={[name, where].filter(Boolean).join(', ')}
      >
        <button className="text-btn" onClick={() => onLive(target, 'load')}>
          <Icon name="play" size={18} /> Play
        </button>
        <button className="text-btn" onClick={() => onLive(target, 'insert')}>
          Play next
        </button>
        <button className="text-btn" onClick={() => onLive(target, 'add')}>
          Add to end
        </button>
      </PageHead>

      <Status error={info.error ?? tracks.error} loading={info.loading && !info.data} />

      {tracks.data?.limited && (
        <p className="page-note">
          This recording is above the maximum sample rate set for the Relisten plugin, so it plays as MP3.
        </p>
      )}

      {sources.length > 1 && (
        <section className="shelf">
          <header className="shelf-head">
            <h2>{sources.length} recordings</h2>
          </header>
          <ul className="live-sources">
            {sources.map((s) => (
              <li key={s.id}>
                <button className={'live-source' + (s.id === playing ? ' is-picked' : '')} onClick={() => setPick(s.id)} aria-pressed={s.id === playing}>
                  <b className="live-kind">{s.kind}</b>
                  <span className="live-rating">{s.rating > 0 ? `${s.rating.toFixed(1)} (${s.reviews})` : ''}</span>
                  <span className="live-length">{fmtDuration(s.duration)}</span>
                  <span className="live-format">{FORMAT[s.format]}</span>
                  <span className="live-notes">{s.notes}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {list.length > 0 && (
        <p className="page-meta live-total">
          {list.length} {list.length === 1 ? 'track' : 'tracks'}, {fmtDuration(total)}
          {tracks.data ? `, ${FORMAT[tracks.data.format]}` : ''}
        </p>
      )}
      <ol className="rows album-tracks">
        {list.map((t, i) => {
          const track: Track = { id: 0, title: t.title, duration: t.duration }
          return (
            <FragmentRow key={i} heading={sets.size > 1 && (i === 0 || list[i - 1].set !== t.set) ? t.set : undefined}>
              <TrackRow track={track} lead={<span className="row-num">{i + 1}</span>} sub={undefined} actions={[]} />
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
