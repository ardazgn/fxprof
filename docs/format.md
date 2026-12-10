# The FiveM profiler JSON format

This page records what fxprof knows about the file written by FiveM's / FXServer's
built-in profiler (`profiler saveJSON <file>`; `profiler view` builds the same JSON in
memory). It separates what was **confirmed by reading the source** from what is **assumed**.

Research done December 2026 against `citizenfx/fivem` `master`. No real profile captured
from a running server or client was available while writing this, so the bundled fixtures
are synthetic. They follow the converter code line by line, but they have not been diffed
against a real file. If you have a real file that fxprof misreads, please open an issue.

## Sources

| What | Link |
| --- | --- |
| Official usage docs (commands, opening the file in Chrome DevTools) | https://docs.fivem.net/docs/scripting-manual/debugging/using-profiler/ |
| Converter to JSON (`ConvertToJSON`), console commands, resource/tick hooks | https://github.com/citizenfx/fivem/blob/master/code/components/citizen-scripting-core/src/Profiler.cpp |
| Event types, thread id constants, timestamp unit | https://github.com/citizenfx/fivem/blob/master/code/components/citizen-scripting-core/include/Profiler.h |
| Lua thread scopes (`EnterScope(name)` around each coroutine resume) | https://github.com/citizenfx/fivem/blob/master/code/components/citizen-scripting-lua/src/LuaScriptRuntime.cpp |
| Mono GC scopes (`.NET Major GC` / `.NET Minor GC`) | https://github.com/citizenfx/fivem/blob/master/code/components/citizen-scripting-mono/src/MonoComponentHostShared.cpp |
| Server `profiler view`: JSON served at `/profileData.json`, opened through a DevTools URL | https://github.com/citizenfx/fivem/blob/master/code/components/citizen-server-impl/src/InfoHttpHandler.cpp |
| Community how-to thread | https://forum.cfx.re/t/how-to-use-the-profiler-command-to-identify-problematic-scripts/809058 |
| Chrome Trace Event Format (the target format) | https://docs.google.com/document/d/1CvAClvFfyA5R-PhYUmn5OOQtYMH4h6I0nSsKchNAySU |

## Confirmed from source

### Recording model (`Profiler.h`, `Profiler.cpp`)

* The profiler records an in-memory list of `ProfilerEvent { who, what, when, where, why, much }`:
  * `who` is a thread id: `TRACE_THREAD_MAIN = 1`, `TRACE_THREAD_BROWSER = 2`, and `3+` for
    per-resource script threads (see "resource mode" below). `TRACE_PROCESS_MAIN = 1` is used as `pid`.
  * `what` is one of `BEGIN_TICK, ENTER_RESOURCE, EXIT_RESOURCE, ENTER_SCOPE, EXIT_SCOPE, END_TICK`.
  * `when` is in **microseconds** (`std::chrono::microseconds`). `PushEvent` subtracts the
    recording start (`m_offset = usec()` at `StartRecording`), so **timestamps are relative to
    the start of the recording**, not to an epoch.
  * `much` is a memory counter, only non-zero for events pushed by the Lua `lmprof` bridge.
* Hooks (bottom of `Profiler.cpp`):
  * `ResourceManager::OnTick` at priority `INT32_MIN` calls `BeginTick()`, which pushes
    `BEGIN_TICK` on thread 1 and then `EnterScope("Resource Manager Tick")` on thread 2.
    At `INT32_MAX` it calls `EndTick()`, which pushes `EXIT_SCOPE` and `END_TICK`.
  * `Resource::OnEnter` calls `EnterResource(resourceName, "tick")`, and `OnLeave` calls `ExitResource()`.
  * `ResourceEventComponent::OnTriggerEvent` calls `EnterResource(resourceName, "event:" + eventName)`
    at priority -10000001 and `ExitResource()` at +10000001.
  * Natives `PROFILER_ENTER_SCOPE(name)` / `PROFILER_EXIT_SCOPE()` let scripts add their own scopes.
  * All `EnterResource` / `EnterScope` events go to **thread 2**.
* `profiler record <n>` stops when `--m_frames == 0` **inside** `BeginTick`, after the
  `"Resource Manager Tick"` scope has been entered. The last recorded tick is therefore
  always a lone `BeginFrame` plus an unterminated `B` event. fxprof drops that final frame
  and closes the dangling slice.

### JSON produced by `ConvertToJSON`

The output is one JSON object, `{"traceEvents": [...]}`, serialised with
`json.dump(-1, ' ', false, error_handler_t::replace)`: compact, with no indentation and
invalid UTF-8 replaced by U+FFFD. Object keys come out **alphabetically sorted** because
nlohmann::json uses `std::map`. All events have `pid: 1`.

The array starts with this fixed preamble:

| ph | name | tid | notes |
| --- | --- | --- | --- |
| `M` | `process_name` | 1 | `args.name = "Browser"` |
| `M` | `thread_name` | 1 | `args.name = "CrBrowserMain"` |
| `M` | `thread_name` | 2 | `args.name = "CrRendererMain"` |
| `M` | `thread_name` | 3+ | one per profiled resource in resource mode; `args.name` = resource identifier |
| `I` | `TracingStartedInBrowser` | 1 | `cat: disabled-by-default-devtools.timeline`, `args.data.frames[0] = {frame:"FADE", url:"https://cfx.re/", name:"CitizenFX", processId:1}` |

Then each recorded event maps to these trace events:

| Recorded event | Trace event(s) | tid |
| --- | --- | --- |
| `BEGIN_TICK` | `I` `BeginFrame` (`cat: disabled-by-default-devtools.timeline.frame`, `s: "t"`, `args.layerTreeId: null`) | 1 |
| `END_TICK` | `I` `ActivateLayerTree` (`args.frameId`), `I` `DrawFrame`, `O` `Screenshot` (`id`, `args.snapshot` = base64 JPEG) | 1 |
| `ENTER_RESOURCE` | `B`, `cat: blink.user_timing`, **`name: "<why> (<where>)"`**, i.e. `"tick (<resource>)"` or `"event:<eventName> (<resource>)"` | 2 |
| `ENTER_SCOPE` | `B`, `cat: blink.user_timing`, `name: <scope name>` | 2, or 3+ in resource mode |
| `EXIT_*` | `E` with the **same name** as the matching `B`. The converter pairs them with a per-thread stack and drops an `EXIT` that has no open entry. | same as the `B` |
| any event with `much != 0` | additionally `I` `UpdateCounters` with `args.data.jsHeapSizeUsed` | same |

More details:

* The screenshot payload is a real JPEG on the client and a fixed 1×1 placeholder JPEG on the
  server. Client files can be much larger as a result.
* `frameId` / `Screenshot.id` come from a counter that increments for **every** recorded event,
  not once per frame, so they are not consecutive frame numbers. fxprof ignores them.
* Known scope names: `"Resource Manager Tick"`, `".NET Major GC"`, `".NET Minor GC"`, Lua
  coroutine names (below), and anything passed to `PROFILER_ENTER_SCOPE`.
* Lua: `RunThread` wraps every coroutine resume in `EnterScope(name)` when the profiler is
  recording. The default thread name is built as
  `fmt::sprintf("thread %s[%d..%d]", dbgInfo.short_src, linedefined, lastlinedefined)`.
* JS (V8) and C# (mono v2) runtimes add no per-function scopes. Their time shows up only
  inside `tick (<res>)` / `event:… (<res>)` entries.

### Other commands

* `profiler save <file>` writes a **msgpack** `{ticks, events, threads}` structure, not JSON.
  fxprof detects it and asks for `saveJSON`. `profiler view <file>` converts such a file back to JSON.
* `profiler resource <name|*> [frames]` (resource mode) also attaches the Lua `lmprof`
  instrumenting profiler. Lua function enter and exit events are then pushed as `ENTER_SCOPE` /
  `EXIT_SCOPE` on a per-resource thread id (3+), carrying a memory counter. This produces
  much deeper stacks and `UpdateCounters` events.
* On the server, `profiler view` prints
  `…inspector.html?loadTimelineFromURL=https://<web_baseUrl>/profileData.json`. That
  `profileData.json` is the same JSON and can be saved and dropped into fxprof.

## Assumed / inferred (not verified against a real file)

* **The exact Lua scope label.** `short_src` for FiveM chunk names is assumed to look like
  `@resource/file.lua`, which would give names like `thread @qb-hud/client.lua[29..34]`. The
  official docs' screenshot shows file and line numbers in the tooltip, which is consistent
  with this, but we could not read the screenshot text. fxprof does not depend on this format;
  it is only used in fixtures.
* **What `tick (<res>)` means.** `OnEnter` fires every time a resource's scripting environment
  is entered, not only on its tick. That includes event handlers, exports and ref callbacks.
  An event therefore shows up as `event:x (res)` with a nested `tick (res)` inside. fxprof
  treats a `tick` entry nested directly in an entry of the same resource as part of the outer
  cause. This interpretation is inferred from the source, not observed.
* **Per-thread ordering.** We assume events on one thread appear in chronological order. They
  are pushed sequentially into a `tbb::concurrent_vector`; the `lmprof` path uses its own
  clock. fxprof checks this and re-sorts a thread (stable) if it finds the order violated.
* **Server vs client.** Both run the same converter (`Profiler.cpp` is shared). Only the
  screenshot payload and the `citizen:/` path prefix (client) differ. On the client the
  file is written below the `citizen:/` virtual device, so its exact folder on disk is not
  confirmed here.
* **Older builds.** We only read current `master`. Older server artifacts may emit slightly
  different names. fxprof's resource matching uses the generic pattern `^(.*) \(([^()]+)\)$`.

## How fxprof interprets the file

* **Flavor detection.** A file is treated as FiveM if `TracingStartedInBrowser` has a
  `cfx.re` / `CitizenFX` frame, or if it contains a `Resource Manager Tick` slice, or at least 3
  `tick (…)` / `event:… (…)` slices. Anything else is a generic Chrome trace.
* **Accepted shapes.** `{traceEvents: [...]}` or a bare array. An unterminated array is
  accepted, as the Trace Event Format allows. Gzip is accepted too. `B`/`E` pairs and `X`
  (complete) events are supported. Async (`b`/`e`), flow and sample events are ignored.
* **Ticks / frames.** Each `BeginFrame` starts a tick. The *script tick time* runs from
  `BeginFrame` to the next `DrawFrame` (BEGIN_TICK → END_TICK). The *frame interval* runs to
  the next `BeginFrame`. "% of frame" uses the summed frame intervals (wall clock). Generic
  traces have no ticks, so the whole trace counts as one span.
* **Resource time is exclusive of nested resources.** If resource A's tick triggers an event
  handled by B, the nested `event:… (B)` time is subtracted from A and counted for B. Scopes
  such as Lua threads count toward the resource that encloses them.
* **Avg / tick** = total ÷ number of recorded ticks. This matches the "per frame" reading
  people know from `resmon`. **Max tick** = the largest per-tick sum for that resource.
  A resource is flagged when its max tick exceeds the threshold (default 5 ms).
* **Top 20** groups slices by name and ranks them by *self* time (time not spent in child slices).
