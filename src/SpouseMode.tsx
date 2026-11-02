import { useEffect, useRef, useState } from 'react'
import * as lms from './lms'
import type { Spouse, SpouseArtist } from './spouse'
import { Icon } from './ui'

const SEARCH_MS = 200

export function SpouseMode({
  spouse,
  onChange,
  hidden,
}: {
  spouse: Spouse
  onChange: (s: Spouse) => void
  hidden: number
}) {
  const [open, setOpen] = useState(false)
  const [term, setTerm] = useState('')
  const [found, setFound] = useState<SpouseArtist[]>([])
  const root = useRef<HTMLDivElement>(null)
  const chosen = new Set(spouse.artists.map((a) => a.id))

  // Close on a click elsewhere or Escape. Escape stops here, or it would also discard the draft.
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setOpen(false)
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', esc)
    }
  }, [open])

  useEffect(() => {
    const q = term.trim()
    if (!q) return
    let stale = false
    const timer = setTimeout(() => {
      lms.searchArtists(q).then(
        (artists) => !stale && setFound(artists.map((a) => ({ id: a.id, name: a.artist }))),
        () => !stale && setFound([]),
      )
    }, SEARCH_MS)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [term])

  const add = (a: SpouseArtist) => {
    if (!chosen.has(a.id)) onChange({ on: true, artists: [...spouse.artists, a] })
  }
  const remove = (id: number) => onChange({ ...spouse, artists: spouse.artists.filter((a) => a.id !== id) })
  const turn = (on: boolean) => {
    onChange({ ...spouse, on })
    // Nothing to leave out yet, so go straight to choosing.
    if (on && !spouse.artists.length) setOpen(true)
  }

  const shownHidden = spouse.on && hidden > 0

  return (
    <div className="spouse" ref={root}>
      <div className="fresh" role="group" aria-label="Spouse mode: leave chosen artists out of mixes">
        <span>Spouse mode</span>
        <div className="segmented">
          <button aria-pressed={!spouse.on} onClick={() => turn(false)}>
            Off
          </button>
          <button aria-pressed={spouse.on} onClick={() => turn(true)}>
            On
          </button>
        </div>
        <button className="text-btn" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          Artists{spouse.artists.length > 0 && ` (${spouse.artists.length})`}
        </button>
        <span className="fresh-hidden" aria-hidden={!shownHidden}>
          {shownHidden ? `${hidden} hidden` : ''}
        </span>
      </div>
      {open && (
        <div className="spouse-panel" role="dialog" aria-label="Artists spouse mode leaves out">
          <input
            type="search"
            className="spouse-search"
            placeholder="Find an artist to leave out"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            autoFocus
            aria-label="Find an artist"
          />
          {term.trim() && (
            <ul className="spouse-list" aria-label="Matching artists">
              {found.filter((a) => !chosen.has(a.id)).map((a) => (
                <li key={a.id}>
                  <button onClick={() => add(a)}>
                    <Icon name="add" size={16} /> {a.name}
                  </button>
                </li>
              ))}
              {!found.length && <li className="spouse-empty">No artists match</li>}
            </ul>
          )}
          <h3 className="spouse-label">Left out</h3>
          {spouse.artists.length ? (
            <ul className="spouse-list">
              {spouse.artists.map((a) => (
                <li key={a.id}>
                  <button onClick={() => remove(a.id)} aria-label={`Stop leaving out ${a.name}`}>
                    <Icon name="cut" size={16} /> {a.name}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="spouse-empty">No artists chosen yet.</p>
          )}
        </div>
      )}
    </div>
  )
}
