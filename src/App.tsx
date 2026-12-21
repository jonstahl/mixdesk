import { useCallback, useEffect, useRef, useState } from 'react'
import * as lms from './lms'
import type { Seed, Track } from './lms'
import { usePlayer } from './usePlayer'
import { NowPlaying } from './NowPlaying'
import { RunningOrder } from './RunningOrder'
import { Draft, type DraftState, type Fresh } from './Draft'
import { shownTracks } from './shownTracks'
import { Search } from './Search'
import { Library } from './Library'
import { Live } from './Live'
import { Settings } from './Settings'
import { Stats } from './Stats'
import { useMedia } from './useMedia'
import { go, href, useRoute, type Route } from './router'
import { accentFromCover, paletteFromCover, type Rgb } from './palette'
import type { Spouse } from './spouse'
import { isChristmasSeason, PLAYS_PER_SEASON, seasonStart, spreadShuffle } from './christmas'
import { Icon } from './ui'
import { VolumeControl } from './VolumeControl'
import { PlayerPicker } from './PlayerPicker'

const PLAYER_KEY = 'mixdesk.player'
const LEAVE_MS = 160
const CURSOR_IDLE_MS = 4000
// How soon to ask for the players again when LMS didn't answer, and how often
// to look for players that have come or gone.
const PLAYERS_RETRY_MS = 3000
const PLAYERS_REFRESH_MS = 30000
// How often to ask whether the library has been rescanned.
const LIBRARY_CHECK_MS = 60000

type Toast = { text: string; undo?: () => void; ms?: number }

function readSaved(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

// Used until the server's setting arrives, and when its plugin predates the setting.
const FRESH_DEFAULT: Fresh = { on: true, max: 2 }
// Stop after this many extra MusicIP calls to refill a mix the filter thinned out.
const TOP_UPS = 3
// How often to look at the calendar, so Christmas mode comes and goes on a desk left open.
const SEASON_CHECK_MS = 60 * 60 * 1000

export default function App() {
  const route = useRoute()
  // Settings closes back to wherever you were before opening it.
  const [beforeSettings, setBeforeSettings] = useState<Route>({ page: 'queue' })
  useEffect(() => {
    if (route.page !== 'settings') setBeforeSettings(route)
  }, [route])
  const closeSettings = () => go(beforeSettings)
  const onQueue = route.page === 'queue'
  const onStats = route.page === 'stats'
  const onLibrary = !onQueue && !onStats && route.page !== 'settings'
  // Stats is a desktop page: below the narrow breakpoint (see styles.css) the
  // tab isn't offered and the route falls back to the queue.
  const wide = useMedia('(min-width: 861px)')
  const [statsAvailable, setStatsAvailable] = useState<boolean | null>(null)
  useEffect(() => {
    lms.hasStats().then(setStatsAvailable)
  }, [])
  const statsOn = wide && statsAvailable === true
  const statsSettled = statsAvailable !== null
  useEffect(() => {
    if (onStats && statsSettled && !statsOn) go({ page: 'queue' })
  }, [onStats, statsSettled, statsOn])
  const [players, setPlayers] = useState<lms.Player[]>([])
  const [player, setPlayer] = useState<string | null>(null)
  const { status, tracks, error, refresh, patch, clock } = usePlayer(player)
  useEffect(() => {
    if (player) lms.setMenuPlayer(player)
  }, [player])

  // Flip the button at once; LMS's answer (or the next poll) confirms it.
  const togglePlay = () => {
    if (!player) return
    const playing = status?.mode === 'play'
    patch({ mode: playing ? 'pause' : 'play' })
    ;(playing ? lms.pause(player) : lms.play(player)).catch(() => {}).then(refresh)
  }
  const [selected, setSelected] = useState<number | null>(null)
  const [leaving, setLeaving] = useState<Set<number>>(new Set())
  const [draft, setDraft] = useState<DraftState | null>(null)
  // Going to another page leaves an open draft waiting behind its own tab.
  const [draftAside, setDraftAside] = useState(false)
  useEffect(() => setDraftAside(true), [route])
  const draftOpen = draft !== null && !draftAside
  const [draftSel, setDraftSel] = useState(0)
  const [cursorOn, setCursorOn] = useState(false)
  const [variety, setVarietyState] = useState(6)
  const [fresh, setFresh] = useState(FRESH_DEFAULT)
  const freshRef = useRef(fresh)
  useEffect(() => {
    freshRef.current = fresh
  }, [fresh])
  useEffect(() => {
    lms
      .hasFresh()
      .then((ok) => (ok ? lms.getFresh() : null))
      .then((f) => {
        if (!f) return
        freshRef.current = f
        setFresh(f)
      })
      .catch(() => {})
  }, [])
  const changeFresh = (next: Fresh) => {
    const was = freshRef.current
    freshRef.current = next
    setFresh(next)
    lms.setFresh(next).catch(() => {
      freshRef.current = was
      setFresh(was)
      setToast({ text: "Couldn't save Fresh only to the server" })
    })
  }
  // Fresh only and spouse mode are kept on the server: they stay as set across
  // mixes, visits and devices, and the server applies them to queue refills too.
  const [spouse, setSpouseState] = useState<Spouse>({ on: false, artists: [] })
  const [canSpouse, setCanSpouse] = useState(false)
  const spouseRef = useRef(spouse)
  const spouseSave = useRef<Promise<unknown>>(Promise.resolve())
  useEffect(() => {
    spouseRef.current = spouse
  }, [spouse])
  useEffect(() => {
    lms
      .hasSpouse()
      .then((ok) => (ok ? lms.getSpouse() : null))
      .then((s) => {
        if (!s) return
        setSpouseState(s)
        setCanSpouse(true)
      })
      .catch(() => {})
  }, [])
  const changeSpouse = (next: Spouse) => {
    const was = spouseRef.current
    spouseRef.current = next
    setSpouseState(next)
    // One at a time, so quick changes reach the server in order.
    spouseSave.current = spouseSave.current
      .then(() => lms.setSpouse(was, next))
      .catch(() => {
        setToast({ text: "Couldn't save spouse mode. If Mixdesk was just updated, restart LMS" })
        // Part of it may have been saved, so show what the server has.
        return lms.getSpouse().then(setSpouseState, () => setSpouseState(was))
      })
  }
  // Christmas mode is offered through December, when the server can count the season's plays.
  const [december, setDecember] = useState(() => isChristmasSeason())
  useEffect(() => {
    const id = window.setInterval(() => setDecember(isChristmasSeason()), SEASON_CHECK_MS)
    return () => clearInterval(id)
  }, [])
  const [canChristmas, setCanChristmas] = useState(false)
  useEffect(() => {
    if (december) lms.hasChristmas().then(setCanChristmas)
  }, [december])
  const [christmasBusy, setChristmasBusy] = useState(false)
  const [canMove, setCanMove] = useState(false)
  useEffect(() => {
    lms.hasMove().then(setCanMove)
  }, [])
  const [canCount, setCanCount] = useState(false)
  useEffect(() => {
    lms.hasPlayCounts().then(setCanCount)
  }, [])
  const shown = draft ? shownTracks(draft, fresh, spouse) : []
  const [searching, setSearchingState] = useState(false)
  const [initialTerm, setInitialTerm] = useState('')
  // Updated synchronously: keys typed before the search box renders and takes
  // focus must go into the search term, not fire queue shortcuts.
  const searchingRef = useRef(false)
  const setSearching = (on: boolean) => {
    searchingRef.current = on
    setSearchingState(on)
  }
  const openSearch = (initial = '') => {
    setInitialTerm(initial)
    setSearching(true)
  }
  const [toast, setToast] = useState<Toast | null>(null)
  // The slider's own value while it's being moved; null hands it back to the player's.
  const [volume, setVolumeState] = useState<number | null>(null)
  const volTimer = useRef(0)
  const [playersError, setPlayersError] = useState<string | null>(null)

  // Queue edits run one at a time so indices stay valid between them.
  const chain = useRef<Promise<unknown>>(Promise.resolve())
  // Always the selected player's: an edit may finish after another was chosen.
  const refreshNow = useRef(refresh)
  useEffect(() => {
    refreshNow.current = refresh
  }, [refresh])
  const enqueue = useCallback(
    (op: () => Promise<unknown>) => {
      chain.current = chain.current
        .then(op)
        .catch((e) => setToast({ text: `LMS refused that change: ${e instanceof Error ? e.message : e}` }))
        .then(() => refreshNow.current())
      return chain.current
    },
    [],
  )

  // Keeps asking until LMS answers, then looks again now and then so a player
  // switched on later turns up.
  useEffect(() => {
    let cancelled = false
    let loaded = false
    let failed = false
    let timer = 0
    const load = async () => {
      try {
        const ps = await lms.getPlayers()
        if (cancelled) return
        // Everything asked of LMS at startup failed too (what the plugins can
        // do, the saved settings), so start again now that it's there.
        if (failed) return location.reload()
        loaded = true
        setPlayers(ps)
        setPlayersError(null)
        const saved = readSaved(PLAYER_KEY)
        const pick = ps.find((p) => p.playerid === saved) ?? ps.find((p) => p.connected) ?? ps[0]
        if (pick) setPlayer((cur) => cur ?? pick.playerid)
        timer = window.setTimeout(load, ps.length ? PLAYERS_REFRESH_MS : PLAYERS_RETRY_MS)
      } catch (e) {
        if (cancelled) return
        // Once the app is up, the status poll reports an outage and recovers by itself.
        if (!loaded) {
          failed = true
          setPlayersError(e instanceof Error ? e.message : String(e))
        }
        timer = window.setTimeout(load, PLAYERS_RETRY_MS)
      }
    }
    load()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [])

  // A rescan can add music and hand out new ids, so what was read before it is
  // read again: the library pages by remounting, and spouse mode's artists here.
  const [libraryVersion, setLibraryVersion] = useState(0)
  useEffect(() => {
    let cancelled = false
    const check = () =>
      lms
        .libraryChanged()
        .then(async (changed) => {
          if (!changed || cancelled) return
          setLibraryVersion((v) => v + 1)
          if (!(await lms.hasSpouse())) return
          await spouseSave.current
          const s = await lms.getSpouse()
          if (!cancelled) setSpouseState(s)
        })
        .catch(() => {})
    check()
    const id = window.setInterval(check, LIBRARY_CHECK_MS)
    return () => {
      cancelled = true
      clearInterval(id)
    }
  }, [])

  // The slider's value belongs to the player it was moved for.
  // Only a choice made here is remembered. One made for you, because the usual
  // player hadn't connected yet, would otherwise replace it for good.
  const choosePlayer = (id: string) => {
    clearTimeout(volTimer.current)
    setVolumeState(null)
    setPlayer(id)
    try {
      localStorage.setItem(PLAYER_KEY, id)
    } catch {
      /* private window: fine to forget */
    }
  }

  const changeVolume = (v: number) => {
    setVolumeState(v)
    clearTimeout(volTimer.current)
    volTimer.current = window.setTimeout(() => {
      if (!player) return
      lms
        .setVolume(player, v)
        .catch(() => {})
        .then(() => {
          // Hand the slider back to the player's own volume, so changes made
          // elsewhere show, unless it has been moved again since.
          patch({ volume: v })
          setVolumeState((cur) => (cur === v ? null : cur))
        })
    }, 120)
  }

  // Variety can be set per player, so it's read again when the player changes.
  useEffect(() => {
    if (!player) return
    let stale = false
    lms.getVariety(player).then((v) => {
      if (!stale) setVarietyState(v)
    })
    return () => {
      stale = true
    }
  }, [player])

  const cur = status?.currentIndex ?? 0
  const current = tracks[cur]
  const sel = selected ?? Math.min(cur + 1, tracks.length - 1)

  // The keyboard cursor stays hidden until it's used, then fades out and
  // falls back to the next track. Hidden or not, x/n/m act on `sel`.
  const cursorTimer = useRef(0)
  const showCursor = () => {
    setCursorOn(true)
    clearTimeout(cursorTimer.current)
    cursorTimer.current = window.setTimeout(() => {
      setCursorOn(false)
      setSelected(null)
      setDraftSel(0)
    }, CURSOR_IDLE_MS)
  }

  // Song first: tabs are narrow, so a trailing app name would be cut off.
  const playing = status?.mode === 'play'
  const title = current?.title
  const artist = current?.artist
  useEffect(() => {
    if (!title) {
      document.title = 'Mixdesk'
      return
    }
    const song = artist ? `${title} — ${artist}` : title
    document.title = playing ? song : `⏸ ${song}`
  }, [title, artist, playing])

  // The current cover sets the accent for the whole desk.
  const coverKey = current ? lms.coverUrl(current.coverid, 600) : ''
  const [palette, setPalette] = useState<Rgb[]>([])
  useEffect(() => {
    let stale = false
    paletteFromCover(coverKey).then((p) => !stale && setPalette(p))
    return () => {
      stale = true
    }
  }, [coverKey])
  useEffect(() => {
    let stale = false
    accentFromCover(coverKey).then((c) => {
      if (!stale) document.documentElement.style.setProperty('--accent', c ?? 'var(--amber)')
    })
    return () => {
      stale = true
    }
  }, [coverKey])

  useEffect(() => {
    if (!toast) return
    const id = setTimeout(() => setToast(null), toast.ms ?? 6000)
    return () => clearTimeout(id)
  }, [toast])

  // --- queue actions -----------------------------------------------------

  const cut = (i: number) => {
    const tr = tracks[i]
    if (!tr || !player || leaving.has(i)) return
    setLeaving((s) => new Set(s).add(i))
    setTimeout(() => {
      // By track, not just position: an earlier cut still on its way shifts the rows below it.
      enqueue(() => lms.removeTrack(player, tr.id, i)).then(() =>
        setLeaving((s) => {
          const n = new Set(s)
          n.delete(i)
          return n
        }),
      )
      // On a narrow screen the toast takes too much room for a routine cut.
      if (wide) setToast({ text: `Cut “${tr.title}”`, undo: () => enqueue(() => lms.restoreAt(player, tr.id, i)), ms: 4000 })
    }, LEAVE_MS)
  }

  const playNext = (i: number) => {
    const tr = tracks[i]
    if (!tr || !player || i === cur || i === cur + 1) return
    enqueue(() => lms.moveNext(player, tr.id, i))
    setSelected(i < cur ? cur : cur + 1)
  }

  const jump = (i: number) => {
    const tr = tracks[i]
    if (tr && player) enqueue(() => lms.jumpToTrack(player, tr.id, i))
  }

  // Bulk changes keep a copy of the queue, position and elapsed time so Undo can put it all back.
  const snapshot = () => {
    if (!player) return undefined
    const ids = tracks.map((t) => t.id)
    const index = cur
    const time = status?.time ?? 0
    const p = player
    return () => enqueue(() => lms.restoreQueue(p, ids, index, time))
  }

  const clearPlayed = () => {
    if (!player || cur === 0) return
    const n = cur
    const restore = snapshot()
    enqueue(() => lms.clearPlayed(player, tracks, n))
    setSelected(null)
    setToast({ text: `Cleared ${n} played tracks`, undo: restore })
  }

  // --- drafts ------------------------------------------------------------

  // The mix on screen or on its way. Mixes take seconds, so by the time one
  // arrives it may have been discarded, played, or replaced by another; only
  // the latest request may still show.
  const request = useRef(0)
  const draftSeed = useRef<Seed | null>(null)
  const closeDraft = () => {
    request.current++
    draftSeed.current = null
    setDraft(null)
  }

  const startDraft = useCallback(
    async (seed: Seed) => {
      if (!player) return
      const mine = ++request.current
      const stale = () => mine !== request.current
      setSearching(false)
      setDraftSel(0)
      // A new mix comes to the front; asking again for the same one leaves it where it is.
      if (draftSeed.current !== seed) setDraftAside(false)
      draftSeed.current = seed
      setDraft((d) => (d && d.seed === seed ? { ...d, loading: true, error: undefined, empty: false } : { seed, tracks: [], loading: true }))
      try {
        // Play counts are fetched even with the filter off, so turning it on is instant.
        let { tracks: mix, plays } = await lms.vetMix(await lms.previewMix(player, seed), canCount)
        if ((plays && freshRef.current.on) || spouseRef.current.on) {
          // The filters thin the mix, so ask again for more, up to a few times.
          const want = mix.length
          for (let n = 0; n < TOP_UPS && !stale(); n++) {
            if (shownTracks({ seed, tracks: mix, plays, loading: false }, freshRef.current, spouseRef.current).length >= want) break
            const have = new Set(mix.map((t) => String(t.id)))
            const extra = (await lms.previewMix(player, seed)).filter((t) => !have.has(String(t.id)))
            const more = await lms.vetMix(extra, canCount)
            if (!more.tracks.length) break
            mix = [...mix, ...more.tracks]
            if (plays) plays = { ...plays, ...more.plays }
          }
        }
        if (stale()) return
        setDraft({ seed, tracks: mix, plays, loading: false, empty: !mix.length })
      } catch (e) {
        if (stale()) return
        setDraft({ seed, tracks: [], loading: false, error: e instanceof Error ? e.message : String(e) })
      }
    },
    [player, canCount],
  )

  // Mix buttons are hidden for unanalysed tracks; this covers the M key.
  const mixFrom = (t: Track) => {
    if (lms.isMixable(t)) startDraft({ kind: 'track', id: t.id, label: t.title })
    else setToast({ text: `MusicIP hasn't analysed “${t.title}”, so it can't mix from it` })
  }

  const varietyTimer = useRef(0)
  const changeVariety = (v: number) => {
    setVarietyState(v)
    clearTimeout(varietyTimer.current)
    varietyTimer.current = window.setTimeout(async () => {
      try {
        await lms.setVariety(player, v)
      } catch {
        setToast({ text: "Couldn't save the variety setting to the server" })
        return
      }
      if (draftSeed.current) startDraft(draftSeed.current)
    }, 350)
  }

  const commitDraft = (mode: lms.AddMode) => {
    // Nothing listed yet, or nothing left: loading that would only empty the queue.
    if (!player || !draft || !shown.length) return
    const ids = shown.map((t) => t.id)
    const restore = mode === 'load' ? snapshot() : undefined
    enqueue(() => lms.addTracks(player, ids, mode))
    closeDraft()
    setSelected(null)
    go({ page: 'queue' })
    const verb = mode === 'load' ? 'Playing' : mode === 'insert' ? 'Queued after this track:' : 'Added to the end:'
    setToast({ text: `${verb} mix from ${draft.seed.label}`, undo: restore })
  }

  const cutDraft = (i: number) =>
    setDraft((d) => {
      if (!d) return d
      // The index is into what's listed, which the filters may have thinned.
      const gone = shownTracks(d, fresh, spouse)[i]
      const next = d.tracks.filter((t) => t !== gone)
      setDraftSel((s) => Math.max(0, Math.min(s, shownTracks({ ...d, tracks: next }, fresh, spouse).length - 1)))
      return { ...d, tracks: next }
    })

  const addTrack = (t: Track, mode: 'play' | 'insert' | 'add') => {
    if (!player) return
    setSearching(false)
    enqueue(() => (mode === 'play' ? lms.playTrackNow(player, t.id) : lms.addTracks(player, [t.id], mode)))
    const text = mode === 'play' ? `Playing “${t.title}”` : mode === 'insert' ? `“${t.title}” plays next` : `Added “${t.title}” to the end`
    setToast({ text })
  }

  const addAlbum = (a: lms.Album, mode: lms.AddMode) => {
    if (!player) return
    setSearching(false)
    const restore = mode === 'load' ? snapshot() : undefined
    enqueue(() => lms.addAlbum(player, a.id, mode))
    const text = mode === 'load' ? `Playing ${a.album}` : mode === 'insert' ? `${a.album} plays next` : `Added ${a.album} to the end`
    setToast({ text, undo: restore })
  }

  const liveChain = useRef<Promise<unknown>>(Promise.resolve())
  const addLive = (t: lms.LiveTarget, mode: lms.AddMode) => {
    if (!player) return
    setSearching(false)
    // Undo puts the old queue back by library ids; a show in it has none, so it couldn't come back.
    const restore = mode === 'load' && tracks.every((x) => x.id > 0) ? snapshot() : undefined
    const what = `${t.name} ${t.date}`
    const text = mode === 'load' ? `Playing ${what}` : mode === 'insert' ? `${what} plays next` : `Added ${what} to the end`
    // Finding the show can take most of a minute. These wait for each other but
    // not in the queue's own line, which would hold up skipping and cutting too.
    setToast({ text: `Finding ${what}…`, ms: 45000 })
    liveChain.current = liveChain.current
      .then(() => lms.addLive(player, t, mode))
      .then(() => setToast({ text, undo: restore }))
      .catch((e) => setToast({ text: `Couldn't queue ${what}: ${e instanceof Error ? e.message : e}` }))
      .then(() => refreshNow.current())
  }

  // Everything not yet played twice this season, shuffled into the queue in place of what's there.
  const playChristmas = async () => {
    if (!player || christmasBusy) return
    setChristmasBusy(true)
    try {
      const season = await lms.getChristmas(seasonStart(), PLAYS_PER_SEASON)
      if (!season) {
        setToast({ text: "Christmas mode needs TrackStat's play history, which the server doesn't have" })
        return
      }
      if (!season.tracks.length) {
        setToast({
          text: season.spent
            ? `Every Christmas track has had its ${PLAYS_PER_SEASON} plays this season`
            : 'No Christmas music found. Christmas mode plays the Christmas and Holiday genres.',
        })
        return
      }
      const ids = spreadShuffle(season.tracks).map((t) => t.id)
      const restore = snapshot()
      enqueue(() => lms.addTracks(player, ids, 'load'))
      closeDraft()
      setSelected(null)
      go({ page: 'queue' })
      const rested = season.spent ? ` (${season.spent} resting until next year)` : ''
      setToast({ text: `Playing ${ids.length} Christmas tracks${rested}`, undo: restore })
    } catch (e) {
      setToast({ text: `Couldn't start Christmas mode: ${e instanceof Error ? e.message : e}` })
    } finally {
      setChristmasBusy(false)
    }
  }

  const undo = () => {
    toast?.undo?.()
    setToast(null)
  }

  // --- keyboard ----------------------------------------------------------

  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  // Whether focus was last moved with Tab rather than a click.
  const tabbed = useRef(false)
  keys.current = (e: KeyboardEvent) => {
    const el = e.target
    if (el instanceof Element && el.closest('input, select, textarea')) return
    const meta = e.metaKey || e.ctrlKey
    if (searchingRef.current) {
      const box = document.querySelector<HTMLInputElement>('.search-input')
      const inDialog = el instanceof Element && el.closest('.search')
      if (e.key === 'Escape') setSearching(false)
      else if (meta || (inDialog && (e.key === 'Tab' || e.key === 'Enter' || e.key === ' '))) return
      else if (!box) {
        // Not on screen yet: keep the letter for when it is.
        if (e.key.length === 1) setInitialTerm((t) => t + e.key)
        e.preventDefault()
      } else {
        // The box lost focus. A letter typed now lands in it once it has it back.
        box.focus()
        if (e.key.length !== 1) e.preventDefault()
      }
      return
    }
    // Reached with Tab, a button or link gets its own Enter and Space. After a
    // click the focus is only left over, so they stay shortcuts.
    const own = e.key === 'Enter' ? 'button, a[href]' : e.key === ' ' ? 'button' : ''
    if (own && !meta && tabbed.current && el instanceof Element && el.closest(own)) return
    if (draftOpen && meta && e.key === 'Enter') {
      e.preventDefault()
      commitDraft('load')
      return
    }
    if ((meta && e.key === 'k') || e.key === '/') {
      e.preventDefault()
      openSearch()
      return
    }
    if (meta && e.key === 'z') {
      e.preventDefault()
      undo()
      return
    }
    if (meta || e.altKey) return
    if (e.key === 'Escape' && route.page === 'settings' && !draftOpen) {
      closeSettings()
      return
    }
    if (e.key === ' ' && player) {
      e.preventDefault()
      togglePlay()
      return
    }
    // q and l switch views. While a draft is open they do nothing, since the
    // draft covers both views and leaving it should be deliberate (Esc).
    if (e.key === 'q' || e.key === 'l') {
      e.preventDefault()
      if (!draftOpen) go({ page: e.key === 'q' ? 'queue' : 'library' })
      return
    }
    const down = e.key === 'ArrowDown' || e.key === 'j'
    const up = e.key === 'ArrowUp' || e.key === 'k'
    const cutKey = e.key === 'x' || e.key === 'Backspace' || e.key === 'Delete'
    // The first move only reveals the cursor, so you see where it is before it goes anywhere.
    const reveal = (down || up) && !cursorOn
    if (draftOpen) {
      const n = shown.length
      // In a draft a hidden cursor sits on the seed, so cutting needs it visible first.
      if (down || up || cutKey) {
        if (!reveal && cursorOn) {
          if (down) setDraftSel((s) => Math.min(s + 1, n - 1))
          else if (up) setDraftSel((s) => Math.max(s - 1, 0))
          else cutDraft(draftSel)
        }
        showCursor()
      } else if (e.key === 'r') startDraft(draft.seed)
      else if (e.key === 'Escape') closeDraft()
      else return typeToSearch(e)
      e.preventDefault()
      return
    }
    // Queue shortcuts only apply while the queue is on screen.
    if (!onQueue || !tracks.length) return typeToSearch(e)
    if (down || up) {
      if (!reveal) setSelected(down ? Math.min(sel + 1, tracks.length - 1) : Math.max(sel - 1, 0))
      showCursor()
    } else if (cutKey) cut(sel)
    else if (e.key === 'n') playNext(sel)
    else if (e.key === 'm' && tracks[sel]) mixFrom(tracks[sel])
    else if (e.key === 'Enter') jump(sel)
    else if (e.key === 'u') undo()
    else return typeToSearch(e)
    e.preventDefault()
  }

  // Any other letter starts a search, so typing with search closed can't fire queue shortcuts mid-word.
  const typeToSearch = (e: KeyboardEvent) => {
    if (e.key.length !== 1 || !/\S/.test(e.key)) return
    e.preventDefault()
    openSearch(e.key)
  }
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Tab') tabbed.current = true
      keys.current(e)
    }
    const pointed = () => {
      tabbed.current = false
    }
    window.addEventListener('keydown', h)
    window.addEventListener('pointerdown', pointed, true)
    return () => {
      window.removeEventListener('keydown', h)
      window.removeEventListener('pointerdown', pointed, true)
    }
  }, [])

  // --- render ------------------------------------------------------------

  const unreachable = error ?? playersError

  return (
    <div
      className="desk"
      onClick={(e) => {
        // Any link to a page puts an open draft aside, even one to the page underneath it.
        if ((e.target as Element).closest('a[href^="#/"]')) setDraftAside(true)
      }}
    >
      <header className="topbar">
        <nav className="views" aria-label="View">
          <a href={href({ page: 'queue' })} aria-current={onQueue && !draftOpen ? 'page' : undefined} title="Queue (Q)">
            Queue
            {tracks.length > cur + 1 && <span className="views-count">{tracks.length - cur - 1}</span>}
          </a>
          <a href={href({ page: 'library' })} aria-current={onLibrary && !draftOpen ? 'page' : undefined} title="Library (L)">
            Library
          </a>
          {statsOn && (
            <a href={href({ page: 'stats' })} aria-current={onStats && !draftOpen ? 'page' : undefined} title="What you've been playing">
              Stats
            </a>
          )}
          {draft && (
            <button aria-current={draftOpen ? 'page' : undefined} onClick={() => setDraftAside(false)} title={`Mix from ${draft.seed.label}`}>
              Mix
            </button>
          )}
        </nav>
        <button
          className="search-trigger"
          onClick={() => {
            openSearch()
          }}
        >
          <Icon name="search" size={18} />
          <span>Search</span>
          <kbd>/</kbd>
        </button>
        {december && canChristmas && (
          <button
            className="christmas-btn"
            onClick={playChristmas}
            disabled={!player || christmasBusy}
            title={`Shuffle Christmas music into the queue. Each track plays at most ${PLAYS_PER_SEASON} times a season.`}
          >
            <Icon name="tree" size={18} />
            <span>Christmas</span>
          </button>
        )}
        <div className="topbar-player">
          {players.length > 1 ? (
            <PlayerPicker
              players={players}
              value={player}
              onChange={choosePlayer}
              onMove={
                canMove
                  ? (to) => {
                      if (!player) return
                      enqueue(async () => {
                        await lms.moveTo(player, to.playerid)
                        choosePlayer(to.playerid)
                        setToast({ text: `Moved playback to ${to.name}` })
                      })
                    }
                  : undefined
              }
            />
          ) : (
            <span className="player-name">{players[0]?.name}</span>
          )}
          <VolumeControl
            value={volume ?? status?.volume ?? 0}
            onChange={changeVolume}
          />
          <a
            className="icon-btn"
            href={href(route.page === 'settings' && !draftOpen ? beforeSettings : { page: 'settings', section: 'server' })}
            aria-label="Settings"
            title="Settings"
            aria-current={route.page === 'settings' && !draftOpen ? 'page' : undefined}
          >
            <Icon name="settings" />
          </a>
        </div>
      </header>

      {unreachable && (
        <p className="banner">
          Can't reach Lyrion: {unreachable}. Check that the server is running
          {import.meta.env.DEV ? ' and that LMS_HOST in .env.local is right' : ''}. Mixdesk will keep trying.
        </p>
      )}

      <main className="stage">
        <NowPlaying
          track={current}
          palette={palette}
          status={status}
          clock={clock}
          onToggle={togglePlay}
          onPrev={() => player && enqueue(() => lms.prev(player))}
          onNext={() => player && enqueue(() => lms.next(player))}
          onSeek={(s) => player && lms.seek(player, s).then(refresh)}
          onEnded={refresh}
          onMix={mixFrom}
          player={player}
          onError={(text) => setToast({ text })}
        />
        {draft && draftOpen ? (
          <Draft
            draft={draft}
            tracks={shown}
            fresh={fresh}
            spouse={spouse}
            canSpouse={canSpouse}
            canFresh={canCount}
            variety={variety}
            selected={cursorOn ? draftSel : -1}
            onSelect={(i) => {
              setDraftSel(i)
              showCursor()
            }}
            onCut={cutDraft}
            onReroll={() => startDraft(draft.seed)}
            onVariety={changeVariety}
            onFresh={changeFresh}
            onSpouse={changeSpouse}
            onCommit={commitDraft}
            onDiscard={closeDraft}
          />
        ) : route.page === 'settings' ? (
          <Settings section={route.section} player={player} onClose={closeSettings} />
        ) : onStats ? (
          statsOn ? <Stats onMix={startDraft} onTrack={addTrack} playing={current?.id} /> : null
        ) : route.page.startsWith('live') ? (
          <Live route={route} onLive={addLive} />
        ) : !onQueue ? (
          <Library key={libraryVersion} route={route} onMix={startDraft} onAlbum={addAlbum} onTrack={addTrack} />
        ) : (
          <RunningOrder
            tracks={tracks}
            currentIndex={cur}
            selected={cursorOn ? sel : -1}
            leaving={leaving}
            onSelect={(i) => {
              setSelected(i)
              showCursor()
            }}
            onJump={jump}
            onCut={cut}
            onPlayNext={playNext}
            onMix={mixFrom}
            onClearPlayed={clearPlayed}
          />
        )}
      </main>

      {searching && (
        <Search
          initialTerm={initialTerm}
          onClose={() => setSearching(false)}
          onMix={startDraft}
          onOpen={(r) => {
            setSearching(false)
            setDraftAside(true)
            go(r)
          }}
          onTrack={addTrack}
          onAlbum={addAlbum}
        />
      )}

      {toast && (
        <div className="toast" role="status">
          <span>{toast.text}</span>
          {toast.undo && (
            <button className="text-btn" onClick={undo}>
              Undo <kbd>U</kbd>
            </button>
          )}
        </div>
      )}
    </div>
  )
}
