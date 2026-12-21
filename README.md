# Mixdesk

A web interface for Lyrion Music Server built around one way of listening:
pick a seed track, let MusicIP build the mix, then steer it by cutting and
adding tracks.

![Mixdesk showing a draft mix from Van Lear Rose, with the seed track playing on the left](docs/screenshot.png)

## Requirements

Mixdesk is a front end. All the mixing is done by Lyrion Music Server and
its plugins, so it needs:

| | | |
| --- | --- | --- |
| **Lyrion Music Server** 9.0 or later | Required | Formerly Logitech Media Server. Mixdesk talks to it over its JSON-RPC API. |
| **MusicIP** plugin | Required | Mixdesk asks it for every mix (`musicip mix`) and for the variety setting. Enable it under *Settings → Manage Plugins*, or install it from the plugin list if your LMS doesn't include it. |
| **MusicIP Mixer** (the MusicIP service) | Required | The plugin is only a bridge. The MusicIP service must be running somewhere LMS can reach, with your library analysed. Tracks it hasn't analysed can be played but not mixed from. |
| **Material Skin** plugin | Strongly recommended | The Settings view (gear icon) frames LMS's settings pages as Material styles them. Mixdesk also asks for cover art only at the sizes Material makes LMS pre-cache (150, 300, 600px); without Material, LMS resizes covers on request, which stalls the server while it works. |
| **TrackStat** plugin | Optional | Adds the Stats view (what you've played, and loved tracks you've drifted from) and a star on the now-playing panel that rates the track. It also powers the *Fresh only* filter on draft mixes. Install it from LMS's plugin list and leave its play history on. Without it none of these appear. |
| **Walk With Me** plugin | Optional | Adds *Move playback to…* to the player menu, which takes the queue and position to another player. |
| **Don't Stop The Music** plugin | Optional | Bundled with LMS. Not used by Mixdesk directly, but if you set it to MusicIP mixes it keeps the queue going, and the variety slider applies to it too. |

A modern browser (Chrome, Safari, Firefox, Edge). The app loads its typeface
from Google Fonts, and falls back to a system font when offline.

## Install

### From LMS (recommended)

1. In LMS, open *Settings → Manage Plugins*, scroll to *Additional
   Repositories*, add this URL and save:

   ```
   https://raw.githubusercontent.com/jonstahl/mixdesk/main/repo.xml
   ```

2. Mixdesk now appears in the plugin list. Tick it, apply, and restart LMS
   when asked. LMS offers updates the same way.
3. Open `http://<your-lms>:9000/mixdesk/` on any device.

### By hand

1. Download `Mixdesk-<version>.zip` from the
   [releases](https://github.com/jonstahl/mixdesk/releases) page, or build
   it yourself (below).
2. Unzip it into one of LMS's plugin folders, so you have
   `.../Plugins/Mixdesk/install.xml`. *Settings → Information* lists the
   folders your server reads. For the Docker image this is
   `<config>/cache/Plugins`. Don't use `InstalledPlugins`: LMS removes
   anything there that it didn't install from a repository.
3. Restart LMS, then open `http://<your-lms>:9000/mixdesk/`.

Use one route or the other. A hand-installed copy and a repository-installed
one would both be named Mixdesk.

### Making Mixdesk your home page

By default Mixdesk lives at `/mixdesk/` and your server's address still opens
whichever skin LMS is set to. To show Mixdesk there instead, tick *Use Mixdesk
as LMS homepage* under *Settings → Plugins → Mixdesk*. It takes effect at once,
with no restart. Every skin stays at its own address, such as `/material/` for
Material Skin, and unticking the box puts things back. The option is available
in all the languages LMS supports.

### On a phone

Open Mixdesk in the phone's browser and add it to the home screen: *Share →
Add to Home Screen* in Safari, or *⋮ → Add to Home screen* in Chrome. It then
opens full screen from its own icon. Chrome only installs it as an app from an
`https://` address (such as one from Tailscale); over plain `http://` it adds a
shortcut that opens in a browser tab.

## Develop

Needs Node.js 26 or later.

```
cp .env.example .env.local   # set LMS_HOST to your server, e.g. http://192.168.1.10:9000
npm install
npm run dev                  # http://localhost:5180
```

Vite forwards `/jsonrpc.js` and `/music` to LMS so the browser stays
same-origin. LMS doesn't send CORS headers, so a direct cross-origin call
would fail. It also forwards LMS's settings pages (`/settings`, `/plugins`)
and the files they need (`/html`, `/material`, ...), which the Settings view
shows in a frame.

To build the plugin and copy it to your server:

```
npm test          # queue and draft logic, and the plugin's database code (needs Perl with DBD::SQLite)
npm run package   # build/Mixdesk (the plugin) and build/Mixdesk-<version>.zip
npm run deploy    # package, then copy to MIXDESK_DEPLOY over ssh
```

`MIXDESK_DEPLOY` (in `.env.local`) is `host:path` to a plugin folder on the
server, e.g. `nas:/volume1/docker/lms/cache/Plugins` for a Docker install
whose `/config` is `/volume1/docker/lms`. The version in `package.json` is
stamped into the plugin's `install.xml`.

Restart LMS after the first deploy, and whenever `Plugin.pm` changes. App
changes are live as soon as a deploy finishes; just reload the page.

### Releasing

`npm run package` also rewrites `repo.xml` with the new version, the
release download URL, and the zip's SHA-1. LMS refuses a download whose
SHA-1 doesn't match, so the zip attached to the release must be the one
from that same run:

1. Bump `version` in `package.json` and run `npm run package`.
2. Commit, including `repo.xml`, and tag `v<version>`.
3. Push, then create the GitHub release for the tag with
   `build/Mixdesk-<version>.zip` attached.

## How it works

- **Running order** (right): what's playing and what's next, with each
  track's length. Played tracks are folded away.
- **Draft mixes**: "Mix from" asks MusicIP (`musicip mix`) for a mix *without
  touching the queue*. Cut what you don't want, then play it, queue it after
  the current track, or add it to the end. "New mix" asks again; MusicIP mixes
  are random, so each one is different. Going to another page while a draft is
  open keeps it behind a *Mix* tab.
- **Fresh only** (needs TrackStat) hides tracks from a draft that you've played
  more than a set number of times (2 by default). The switch and the number are
  stored on the server by the plugin (`mixdesk fresh` / `setfresh`), so they
  hold across devices and visits, and Don't Stop The Music follows them too
  (see the patch below). Toggling it in a draft is instant. If the filter
  thins a mix out, Mixdesk asks MusicIP for more, up to three extra times. Play
  counts come from a read-only `mixdesk statplays` query, so after updating the
  app, restart LMS once. Tracks rated 1 star are always left out of mixes.
- **Spouse mode** leaves chosen artists out of mixes. The switch and the artist
  list (picked by search, or from the artists in the draft on screen) are
  stored on the server by the plugin, so they hold across devices and visits.
  In a draft, turning it on is instant and shows how many tracks it hid; if the
  filter thins a mix, Mixdesk asks MusicIP for more, as Fresh only does. A
  track counts as theirs if they're its artist, album artist or track artist;
  composer credits don't. The list is kept and changed by name, so a full
  library rescan doesn't break it. It uses the `mixdesk spouse` / `setspouse` commands, so
  after updating the app, restart LMS once.

  The queue refilling itself (Don't Stop The Music) never passes through the
  app, so for that the filter has to run where MusicIP mixes are built. That
  takes a small patch to the MusicIP plugin's `getMix` in
  `Slim/Plugin/MusicMagic/Plugin.pm`, alongside the genre filter: it reads the
  plugin's `spouse` and `spouse_artists` prefs, skips those artists' tracks
  (never the seed), and asks MusicIP for extra tracks up front to make up the
  batch. The plugin ships the patch as `musicip-artist-filter.sh [path to
  Slim/Plugin/MusicMagic]`, which is safe to repeat; it needs a `Plugin.pm` that
  has the genre filter, and LMS has to restart afterwards. In Docker, run it
  from a script the image runs at container start, such as `custom-init.sh`,
  since `/lms` resets with the container. Mixdesk doesn't patch LMS itself.
  Without the patch, spouse mode
  still filters drafts but not what the queue adds on its own.

  The same script's second step does this for Fresh only: it reads the plugin's
  `fresh` and `fresh_max` prefs and skips tracks TrackStat has played more than
  that many times (never the seed), and tracks rated 1 star whether or not
  Fresh only is on, through the same top-up. It does nothing when TrackStat's
  tables or the Mixdesk plugin are missing, and runs after the artist step, so
  one run brings an older patched `Plugin.pm` up to date. Applying it needs the
  container restarted, not just LMS, since `custom-init.sh` runs at container
  start. Turning it off
  in an open draft brings nothing back, since MusicIP already left the tracks
  out; "New mix" does.
- **Stats** (desktop only, needs TrackStat) charts what TrackStat has
  recorded: plays per day over the last year, the artists you play most, tracks
  you rated 4 or 5 stars but haven't played in over a year, and shuffleable
  picks of albums and tracks you own and have never played. Each list has mix buttons, so
  a number is a place to start a mix from. The range (30 days, 12 months, all
  time) applies to the figures and the artists list; the calendar is always the
  last year, and the rated and never-played lists don't depend on it. Only
  plays of files LMS still has are counted. The figures come from five
  read-only queries the Mixdesk plugin adds (`mixdesk stats`, `statartists`,
  `statlapsed`, `statunplayedalbums`, `statunplayedtracks`), so after updating the app, restart LMS once.
- **Rating**: beside *Mix from this* (phones too) a star rates the playing
  track 5 stars through TrackStat and a thumbs-down rates it 1 star. Pressing
  one that's lit clears the rating. "Loved" means 4 stars or better, as
  TrackStat itself shows them: it treats the odd rating stored on a 1-5 scale
  as unrated, so Mixdesk does too.
- **Variety** slider writes `plugin.musicip:mix_variety` on both the server and
  the selected player. A player's own value overrides the server's when
  MusicIP builds a mix, so setting only the server pref would do nothing for a
  player that has one. Don't Stop The Music uses the same pref for its
  automatic mixes. 0 is repeatable; anything above that is a different random
  draw each time, and the higher it goes the wider the pool.
- **Don't Stop The Music** seeds its next mix from five random tracks across the
  *whole* queue, played tracks included (see
  `Slim/Plugin/DontStopTheMusic/Plugin.pm`, `getMixableProperties`). That's
  why cutting a track, or clearing played tracks, changes where the mix goes.
  Because each refill's tracks join the queue and can seed the next, a mix
  drifts over repeated refills. The patch script's last step limits that: with
  the `seed_pool` pref on `plugin.mixdesk` set to N (for example
  `pref plugin.mixdesk:seed_pool 10` over JSON-RPC), only the first N queue
  tracks can seed a refill. That's the original mix, as long as you don't clear
  played tracks. 0 or unset keeps the stock behaviour. It patches
  `Slim/Plugin/DontStopTheMusic/Plugin.pm`, so it needs the same container
  restart as the other steps.

## Keys

| Key | Running order | Draft |
| --- | --- | --- |
| `/` or `⌘K` | Search | Search |
| `j` `k` / arrows | Move selection | Move selection |
| `x` / Delete | Cut | Cut from draft |
| `n` | Play next | |
| `m` | Mix from selected | |
| `Enter` | Jump to selected | |
| `r` | | New mix |
| `⌘Enter` | | Play this mix (replaces queue) |
| `Esc` | | Discard |
| `u` / `⌘Z` | Undo the last cut or queue replacement | |
| Space | Play / pause | Play / pause |
| `q` / `l` | Go to the queue / library | |

Any other letter opens search with that letter typed in, so you can type
without opening search first. Searches starting with q or l need `/` first.

In search, `Enter` does the obvious thing for each kind of result and the
modifiers mean the same everywhere:

| | Enter | ⌘Enter | Shift+Enter | Alt+Enter |
| --- | --- | --- | --- | --- |
| Track | Mix from it | Play now | Play next | Add to end |
| Album | Open | Play (replaces queue, undoable) | Play next | Add to end |
| Artist | Open | Mix from artist | | |

The highlighted result also shows these as buttons. Mix options only appear
when MusicIP has analysed the track, album or artist. Tracks are listed
first unless the query exactly names an artist or album and no track.

## License

GPL-2.0, the same as Lyrion Music Server. See [LICENSE](LICENSE).
