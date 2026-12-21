import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import * as lms from '../src/lms.ts'
import { shownTracks } from '../src/shownTracks.ts'
import type { DraftState } from '../src/Draft.tsx'

// A queue that behaves as LMS's does where it matters: `track_id` lists give
// each track once, at its last place, and `load` clears before it adds.
let queue: number[]
let cur: number
let sent: string[]
let lastscan: string | undefined
let spouse: string[]
let oldPlugin: boolean

function answer(c: (string | number)[]): unknown {
  const line = c.join(' ')
  const param = (k: string) => c.map(String).find((x) => x.startsWith(`${k}:`))?.slice(k.length + 1)
  if (c[0] === 'status') return { playlist_cur_index: String(cur), playlist_tracks: queue.length, playlist_loop: queue.map((id) => ({ id })) }
  if (c[0] === 'serverstatus') return { lastscan }
  if (line === 'mixdesk spouse') return { on: 1, artists_loop: spouse.map((name, id) => ({ id, name })) }
  sent.push(line)
  if (c[1] === 'setspouse' && !oldPlugin) {
    const [add, remove] = [param('add'), param('remove')]
    if (add) spouse.push(add)
    if (remove) spouse = spouse.filter((n) => n !== remove)
  }
  if (c[0] === 'playlistcontrol') {
    const last = new Map(param('track_id')!.split(',').map((id, i) => [Number(id), i]))
    const ids = [...last].sort((a, b) => a[1] - b[1]).map(([id]) => id)
    if (param('cmd') === 'load') [queue, cur] = [[], 0]
    queue.push(...ids)
  } else if (line.startsWith('playlist index')) cur = Number(c[2])
  else if (line.startsWith('playlist delete')) queue.splice(Number(c[2]), 1)
  else if (line.startsWith('playlist move')) {
    const playing = queue[cur]
    queue.splice(Number(c[3]), 0, ...queue.splice(Number(c[2]), 1))
    cur = queue.indexOf(playing)
  }
  return {}
}

globalThis.fetch = (async (_url: string, init: RequestInit) => {
  const { params } = JSON.parse(init.body as string)
  return Response.json({ result: answer(params[1]) })
}) as typeof fetch

beforeEach(() => {
  queue = [1, 2, 3, 4, 5, 6]
  cur = 2
  sent = []
  spouse = ['Abba']
  oldPlugin = false
})

test('undo puts back a queue with repeated tracks, on the right one', async () => {
  const before = [1, 2, 1, 3, 3, 4, 1]
  queue = [9]
  await lms.restoreQueue('p', before, 3, 0)
  assert.deepEqual(queue, before)
  assert.equal(cur, 3)
})

test('a jump finds the track after rows above it have gone', async () => {
  queue.splice(3, 1) // 4 was cut after the click on 6 at index 5
  await lms.jumpToTrack('p', 6, 5)
  assert.equal(queue[cur], 6)
})

test('play next goes after the playing track from either side', async () => {
  await lms.moveNext('p', 6, 5)
  assert.deepEqual(queue, [1, 2, 3, 6, 4, 5])
  await lms.moveNext('p', 1, 0)
  assert.deepEqual(queue, [2, 3, 1, 6, 4, 5])
  assert.equal(queue[cur], 3)
})

test('a track that has gone is left alone', async () => {
  await lms.jumpToTrack('p', 99, 1)
  await lms.moveNext('p', 99, 1)
  await lms.removeTrack('p', 99, 1)
  assert.deepEqual(sent, [])
})

test('spouse mode sends only what changed, by name', async () => {
  const [abba, bjork] = [{ id: 1, name: 'Abba' }, { id: 2, name: 'Björk' }]
  await lms.setSpouse({ on: false, artists: [abba] }, { on: true, artists: [abba] })
  await lms.setSpouse({ on: true, artists: [abba] }, { on: true, artists: [abba, bjork] })
  await lms.setSpouse({ on: true, artists: [abba, bjork] }, { on: true, artists: [bjork] })
  assert.deepEqual(sent, ['mixdesk setspouse on:1', 'mixdesk setspouse add:Björk', 'mixdesk setspouse remove:Abba'])
})

test('a plugin that ignores the change is reported', async () => {
  oldPlugin = true
  await assert.rejects(lms.setSpouse({ on: true, artists: [] }, { on: true, artists: [{ id: 2, name: 'Björk' }] }))
})

test('the library counts as changed once a scan has finished', async () => {
  lastscan = '100'
  assert.equal(await lms.libraryChanged(), false)
  lastscan = undefined // scanning
  assert.equal(await lms.libraryChanged(), false)
  lastscan = '200'
  assert.equal(await lms.libraryChanged(), true)
  assert.equal(await lms.libraryChanged(), false)
})

test('Fresh only and spouse mode hide their own tracks and keep the seed', () => {
  const draft: DraftState = {
    seed: { kind: 'track', id: 1, label: '' },
    tracks: [1, 2, 3, 4].map((id) => ({ id, title: '', artist_id: String(id) })),
    plays: { 1: 9, 2: 9, 3: 2 },
    loading: false,
  }
  const ids = (fresh: boolean, on: boolean) =>
    shownTracks(draft, { on: fresh, max: 2 }, { on, artists: [{ id: 1, name: 'a' }, { id: 4, name: 'd' }] }).map((t) => t.id)
  assert.deepEqual(ids(false, false), [1, 2, 3, 4])
  assert.deepEqual(ids(true, false), [1, 3, 4])
  assert.deepEqual(ids(false, true), [1, 2, 3])
  assert.deepEqual(ids(true, true), [1, 3])
})
