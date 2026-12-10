# fxprof

**Drop in a FiveM profiler file and see which resource is eating your server tick.**

FiveM and FXServer ship a built-in profiler (`profiler record` / `profiler saveJSON`). The file
it writes is a Chrome trace. You can open it in DevTools, but it is hard to answer simple questions
there: which resource costs the most per tick? Which one causes the hitches? Did my fix actually help?

fxprof is a small, open-source static web app that answers those questions:

- **Per-resource table**: total ms, average per tick, worst tick, longest single call, % of frame
  time and call count. Columns are sortable, and resources with a tick over your hitch threshold
  (default **5 ms**) are flagged. Click a row to split its time by cause (`tick`, `event:…`).
- **Timeline / flame chart**: canvas-rendered, with wheel zoom, drag pan and hover tooltips. A
  per-tick overview strip shows hitches in red.
- **Top 20**: the most expensive events and Lua threads by self time.
- **Compare**: load a "before" and an "after" profile to get the per-resource delta in ms and %.
- **Share**: one click copies a link. The *aggregated summary* (never the raw file) is
  compressed into the URL fragment, and the link opens a read-only view.
- Handles big files (50 MB+). Parsing runs in a Web Worker; gzipped `.json.gz` files are accepted too.
- Dark and light themes.

> Screenshot: _placeholder – add `docs/img/screenshot.png` here_

## Privacy

**fxprof runs entirely in your browser.** Your profile is read locally and never uploaded; there
is no backend. Share links carry only the aggregated numbers (resource names and timings). They
sit in the `#fragment` part of the URL, which browsers do not send to the server hosting the page.

## Record a profile in FiveM

In the **server console** or the **client F8 console**:

```text
profiler record 500           # capture 500 ticks (use "profiler record start" / "profiler record stop" for open-ended)
profiler status               # shows progress; wait for "Stopped the recording"
profiler saveJSON fxprof.json # write the trace to disk
```

- On a server, the file is written to the server's working directory (where `run.bat` /
  `run.sh` lives).
- On a client, the path is resolved under FiveM's `citizen:/` folder.
- On a server, `profiler view` prints a DevTools link ending in `/profileData.json`. That URL
  serves the same JSON, so you can save it and drop it into fxprof.
- Use `saveJSON`, not `save`: `profiler save` writes a msgpack file that fxprof cannot read.

Then open fxprof and drag the file onto the page, or click **Load sample** to try it first.

Tip: to measure a fix, record the same scenario before and after, then use the **Compare** tab.
Per-tick averages make recordings of different lengths comparable.

## How the numbers are computed

See [`docs/format.md`](docs/format.md) for the file format, which parts are confirmed from the
`citizenfx/fivem` source and which are assumed, and the exact definitions. In short:

- A *tick* runs from `BeginFrame` to `DrawFrame`, which wrap the resource manager tick.
- Resource time comes from the `tick (<resource>)` and `event:<name> (<resource>)` slices.
  It is **exclusive**: if resource A triggers an event handled by B, that time counts for B, not A.
- *Avg / tick* = total ÷ recorded ticks, which is roughly what `resmon` shows. *Max tick* is
  the worst single tick for that resource.
- Any other Chrome trace-event file also opens. In that case top-level events are grouped by
  name instead of by resource.

## Development

Requires Node 20.19+ (Node 22.18+/23.6+ to run `npm run sample`).

```bash
npm install
npm run dev        # dev server
npm test           # vitest: parser, aggregation, compare, share round-trip, 50MB+ perf test
npm run build      # type-check + production build into dist/
npm run preview    # serve dist/ locally
npm run sample     # regenerate public/sample.json and public/sample-after.json
```

Project layout:

```text
src/lib/parser.ts     trace JSON -> columnar slices, frames, resources (pure, runs in the worker)
src/lib/aggregate.ts  per-resource table, top 20, frame stats
src/lib/compare.ts    A/B delta
src/lib/share.ts      summary <-> compressed URL fragment
src/lib/synth.ts      synthetic FiveM-format trace generator (tests + sample)
src/worker.ts         Web Worker entry
src/ui/*              DOM helpers, sortable table, canvas flame chart
docs/format.md        format research notes
```

The bundled sample files are **synthetic**. They are generated to match the converter in
FiveM's source, not recorded on a real server.

## Deploy (GitHub Pages)

The build uses a relative base path (`base: './'`), so `dist/` works from any sub-path, such as
`https://<user>.github.io/fxprof/` or `https://example.com/fxprof/`.

**With GitHub Actions** (included): push to `main`, then in the repository go to *Settings → Pages* and
set *Source* to **GitHub Actions**. `.github/workflows/pages.yml` runs the tests, builds the
site and publishes `dist/`.

**Manually**: run `npm run build` and upload the contents of `dist/` to any static host
(GitHub Pages `gh-pages` branch, Netlify, Cloudflare Pages, nginx…). No server-side code is needed.

## License

MIT © Arda Ozgun. Not affiliated with or endorsed by Cfx.re / Rockstar Games.
