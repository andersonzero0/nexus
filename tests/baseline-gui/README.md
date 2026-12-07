# GUI baseline (browser and desktop)

Measures what an agent actually gets done with the **browser** and the **desktop** of a running Machine, through the public REST API.
`tests/reference` (spec 004) covers folders, terminal and MCP and says desktops are not part of it; this fills that gap.

```bash
NEXUS_PASSPHRASE=... node tests/baseline-gui/run.ts --model gemma4:e2b                      # all 8 tasks, via POST /agents/:id/executions
NEXUS_PASSPHRASE=... node tests/baseline-gui/run.ts --model gemma4:e2b --via conversation   # same tasks through the chat path
NEXUS_PASSPHRASE=... node tests/baseline-gui/run.ts --model gemma4:e2b --tasks 'g04*,g08*' --repeat 3 --keep --label probe
```

Needs `pnpm dev`, a running Machine (browser and desktop resources), Ollama, and the owner passphrase in `NEXUS_PASSPHRASE` (never written to a file).
Options: `NEXUS_URL` (default `http://127.0.0.1:7700/api`), `--provider "<label>"` (default `Local Ollama`), `--timeout <s>` (default 240),
`--keep` (keep the agents and their history to inspect the tool calls), `--label <prefix>` (prefix of the report files, so a run does not overwrite another).

Each run gets a **throwaway agent** with only the tools of the task and a grant on the Machine's existing browser/desktop resources. The owner's
approval policies are not touched (a run that needs an approval is recorded as `needs_approval`, not approved). The browser is reset to one blank
tab before each run. Agents are deleted at the end unless `--keep`. The tasks use public pages (example.com, Wikipedia, httpbin.org), so a
failure can also be the site; read a single result as direction, not as precision.

Success is checked on the final answer (regex) and, for click/type tasks, on the **real URL of the browser** read from Chromium's CDP list.

**Before measuring after a change to `packages/contracts`:** the running services import its `dist`, and tool descriptions/schemas reach the database
only through `pnpm db:migrate`. `pnpm dev` now builds the packages first; with a stack that is already running, run
`pnpm --filter @nexus/contracts build && pnpm db:migrate`. (Not doing this made the first measurements below wrong: see "How the numbers moved".)

## Results with everything live (2026-12-03)

| task | gemma4:e2b (4.6B) | qwen3.5 9B | what it does |
|---|---|---|---|
| g01 read the title | PASS 16 s | PASS 62 s | |
| g02 read a link's text | PASS 16 s | PASS 79 s | |
| g03 long page (Wikipedia) | PASS 9 s | PASS 99 s | |
| g04 click a link | PASS 28 s | PASS 93 s | |
| g05 fill and submit a form | PASS 80 s | PASS 200 s | 3 failed clicks/types on the way, recovers |
| g06 screenshot, describe | PASS 21 s | PASS 137 s | |
| g07 desktop, look | PASS 10 s | PASS 59 s | |
| g08 desktop, click the address bar and type a URL | FAIL (1/4 in a repeat of 4) | PASS 199 s | |
| **total** | **7/8** | **8/8** | |
| through the chat (`--via conversation`) | 4/4 (g01, g04, g06, g08) | not run | |

`g08` by coordinate frame (3 runs each, `reports/coords-*`):

| model | pixels of the screenshot | 0-1000 grid (now the default) |
|---|---|---|
| gemma4:e2b | 3/3, 84 to 175 s | 3/3, 61 to 84 s |
| qwen3.5 9B | **0/3** | **3/3**, 168 to 214 s |

The grid is the default; `NEXUS_DESKTOP_COORDS=pixels` brings pixels back.

## How the numbers moved

Before any fix (first run, gemma4:e2b): **6/8**, and `g04` took 137 s because every wrong click waited 30 s. The qwen3.5 9B first ran **blind** (its "sees
images" flag was guessed from the name) and answered "Notepad" for a Chromium window; with vision detected it passed `g06` and `g07`.

For a while `g08` looked like a localisation problem of the models (0 of 8 runs over several changes). It was not: the tool descriptions and the
`desktop.keyboard` schema fixes were in the code but **not live**, because `packages/contracts/dist` was from November and the catalog is loaded into the
database from it. Once the stale `dist` was rebuilt and the catalog re-applied, `g08` went from 0 to 3/3 on gemma and the 9B needed only the grid.

## What the baseline found (all fixed)

1. `desktop.mouse` with no `x`/`y` clicked at (0, 0) and answered `ok: click`. Now refused with how to get a position.
2. The agent points at a half-size screenshot, the click landed on the real screen at half the distance. Positions are converted (pixels by the scale, grid by the real screen size). A position outside the grid is refused, not pulled to the edge.
3. `browser.read_page` in accessibility mode printed **no element refs**, while `click`/`type` expect them. It now uses Playwright's `ai` mode (`[ref=e12]`).
4. A click or type on a missing element waited 30 s. Now 8 s, with an error that says what to do; `:contains(...)` is accepted as `:has-text(...)`; a `ref` that is not a ref (the model passed the resource name) is refused at once.
5. Bad input got `input must match exactly one schema in oneOf`. Errors now list the accepted fields and the exclusive alternatives. `desktop.keyboard` types `text` when the model also sends `keys`, and types `keys` that spell a word.
6. The conversation window guard counted the base64 of a screenshot as prompt text, so one screenshot made a chat fail with `CONTEXT_WINDOW_EXCEEDED`. Images now cost a fixed amount, and only the ones actually sent.
7. A removed container left the Machine `failed` forever, and a replaced container left a stale Chromium profile lock (`BROWSER_DOWN`). Both fixed in the environment code and the image.
8. A thinking model on Ollama (qwen3, qwen3.5, gemma4) can put its whole reply in `message.reasoning` and leave `content` empty. The run ended "completed" with no result. With no tool call the reasoning is now the reply.
9. The "sees images" flag was guessed from the model name. Discovery now reads `capabilities` from Ollama's `/api/show` (the owner's choice still wins).
10. The desktop screenshot carries a line with its size and the coordinate frame, and an out-of-range click is explained in that frame.
11. `pnpm dev` ran on a stale `dist` of the workspace packages (the cause of the long detour above); it builds them first now.

## After-action screenshot and the Chromium bubble

`desktop.mouse` and `desktop.keyboard` now return the screen right after the action (`NEXUS_DESKTOP_RESULT_SHOT=off` returns only the text), so a model
that cannot place a click exactly sees where it landed. On `g08` with gemma4:e2b: grid only 4/7 runs, grid plus the after-action screenshot 7/13
(2/4, 2/4, 3/5), so no measurable change in success; runs are faster (38 to 70 s). It stays on because the feedback is what lets a model correct itself, and
it is capped by the 3-image limit.

Seeing the result also exposed an environment artifact: after a container is replaced, Chromium draws a "Restore pages? Chromium didn't shut down
correctly" bubble over the address bar, and one model asked "do you want me to click Restore?". The profile is now marked clean and Chromium starts with
`--hide-crash-restore-bubble --noerrdialogs`.

Geometry of the Machine (1280x720): the address bar is at y of about 92 px, a band from 75 to 108, which is about 128 on the grid (104 to 150). The tab strip
is above it. The clicks gemma makes (y of 100 on the grid is 72 px) land a few pixels above the bar. The `xdotool` typing itself is correct: `:` and every
other character arrive; when a `:` is missing the model wrote it that way.

## Desktop applications that are not a browser (g09, g10)

`g09` opens the file manager from the Applications menu and `g10` creates a folder in an open file manager; the runner checks the Machine itself (a process, a
directory), not the model's words. Result: **gemma4:e2b 0/4 and qwen3.5 9B 0/6 (0/2 even with 900 s)**. The 9B keeps clicking near the target, then ends its turn
saying it will try again; the gemma creates the folder with Ctrl+Shift+N but cannot rename it. Picking menu items and dialog widgets by position is beyond both
models, which is the case for an accessibility tree (AT-SPI) with element refs for the desktop.

The tasks use Thunar on purpose. The base image strips the execute bit from the terminal emulators (`xterm`, `uxterm`, `stterm`, `xfce4-terminal`), so
`terminal.exec` stays the only way to a shell, and the first version of these tasks (type a command in a terminal) cannot work and should not. One related
thing to decide: `xfce4-appfinder` (the "Run Program" dialog, also `xfrun4`) is executable, and a command typed in it would probably run as the desktop user, which
puts a shell behind `desktop.input`. This was not tried; ADR-0006 already says a `terminal.exec` grant is full control of the environment, and the container is the boundary.

## Image budget by context window

The after-action screenshot made the 9B die with `CONTEXT_WINDOW_EXCEEDED` (4548 tokens against Ollama's 4096): three pictures plus the system prompt and tool list do not
fit. The number of images sent now depends on the window (1 up to 8k tokens, 2 up to 16k, 3 above or unknown), and the window guard counts the same number.

## Open (what this baseline says to do next)

- **gemma4:e2b places clicks within a few pixels but not reliably** (`g08` about 55 %); the 9B is reliable (3/3 and 8/8 runs). Nothing in the harness explains the remaining misses. The next step is to give the model exact boxes instead of asking it to estimate them: an accessibility tree for the desktop (AT-SPI) with element refs and positions, as `browser.read_page` already does for pages.
- `g05` still loses steps to wrong selectors on both models (the model writes `textbox:has-text(...)`); refs are the intended path.
- Only two models; use `--repeat 3` (now the default) or more before drawing conclusions about a single task. The 9B was not run through the chat path.
- The 9B takes about 100 s per step with pictures on this 4 GB GPU, so multi-step desktop tasks need a long timeout; the 4B is 10 to 30 s per step.
- `g07` (name the application window) is brittle: with the window on `about:blank` gemma4:e2b often answers "about:blank" (the tab title) instead of "Chromium", 1/5 and 0/5 in two repeats after the container was recreated, while it passed 4/4 before. It fails the same without the latest change, so it is the question, not the tools.
- `g08` passes when the final URL matches, which includes Chromium's error page for a URL that did not load; it checks that the model typed and sent the URL, not that the site answered.

## A larger model through OpenRouter (2026-12-03)

The owner connected OpenRouter (provider kind `openai_compatible`, base URL `https://openrouter.ai/api/v1`; the key is typed in the UI, never in a file).
Only models with price 0 were used, so the run cost nothing. Data goes to a third party (the provider is flagged "sends data externally").

`nvidia/nemotron-3.5-super-vl:free`, all ten tasks once, with `--ui` (read_ui and target available): **10/10**, 4 to 67 s each (g01 4 s, g05 14 s, g08 9 s, g09 12 s, g10 22 s).
The same tasks gave gemma4:e2b 7/8 and the 9B 8/8 on g01-g08 in 10 to 200 s each, and g09/g10 0/20 on both. So g09 and g10 were a limit of the small local models, not of the harness.

What is NOT shown: whether `read_ui` and `target` mattered for that model. The A/B (g09 and g10 x3, without and with `--ui`) stopped after two runs because the free plan has a daily
request limit (`free-models-per-day`, 50 requests; 1000 with 10 credits of balance). `google/gemma-4-26b-a4b-it:free`, `google/gemma-4-31b-it:free` and `particle-ai/particle-1:free`
answered "temporarily rate-limited upstream" at the first call. A real A/B needs a day's quota or a paid model with the owner's say-so.

The runtime now keeps the cause that a router puts in `error.metadata` (it used to say only "Provider returned error"), which is how the two limits above were told apart.
`providers.ts` lists the providers, the agents' models and each provider's model catalog.

## Comparing variants

`run.ts` writes `model` and `variant` into every result (`--variant <name>`, default `base`; the report files get the variant as a prefix unless `--label` is given). `--repeat` now defaults to 3.

```
node tests/baseline-gui/run.ts --model <m> --tasks 'g09*,g10*' --variant base
node tests/baseline-gui/run.ts --model <m> --tasks 'g09*,g10*' --variant ui     # other flag/branch under test
node tests/baseline-gui/compare.ts --since 2026-12-07 [--model <m>] [--variants base,ui]
```

`compare.ts` prints one table per model: task x variant, `passes/runs`, the 95 % Wilson interval of the pass rate and the median seconds of the passing runs. With 3 runs the interval is wide (1/3 is 6 to 79 %), so only a gap that does not overlap counts; use `--repeat 5` or more for a close call. Reports written before this change have no `variant` and are ignored.

## Harder desktop tasks (g11 to g15)

g01 to g10 are at ceiling for a good model (Nemotron 10/10), so they cannot tell two tool layers apart. g11 to g15 follow the categories of Cua's driver bench (precision, interruptions, two apps), using only what the Machine has (Thunar, Chromium):

| task | what it asks | success is judged by |
|---|---|---|
| g11 drag and drop | drag `note.txt` onto the folder `dest` | file in `dest` with the token, original gone |
| g12 rename | `draft.txt` to `final.txt` (F2 or menu) | `final.txt` has the token, `draft.txt` gone |
| g13 delete with confirm dialog | Shift+Delete `old.txt`, confirm, keep `keep.txt` | `old.txt` gone, `keep.txt` there |
| g14 two apps | read a 4-digit code in a file name, type it into Chromium's URL | final URL has `?code=7391` |
| g15 context submenu | right-click, Create Document, Empty File, name it | `todo.txt` exists (the submenu opens to the left of the menu) |

`success` gained `exists` and `absent` (path checks inside the Machine). Checked without a model: each setup opens Thunar on its folder, and each check fails before and passes after the same action done by shell (g14 is judged on the final URL by the runner). Not yet run with a model.
