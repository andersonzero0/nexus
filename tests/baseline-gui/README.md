# GUI baseline (browser and desktop)

Measures what an agent actually gets done with the **browser** and the **desktop** of a running Machine, through the public REST API.
`tests/reference` (spec 004) covers folders, terminal and MCP and says desktops are not part of it; this fills that gap.

```bash
NEXUS_PASSPHRASE=... node tests/baseline-gui/run.ts --model gemma4:e2b                      # all 8 tasks, via POST /agents/:id/executions
NEXUS_PASSPHRASE=... node tests/baseline-gui/run.ts --model gemma4:e2b --via conversation   # same tasks through the chat path
NEXUS_PASSPHRASE=... node tests/baseline-gui/run.ts --model gemma4:e2b --tasks 'g04*,g08*' --repeat 3 --keep
```

Needs `pnpm dev`, a running Machine (browser and desktop resources), Ollama, and the owner passphrase in `NEXUS_PASSPHRASE` (never written to a file).
Options: `NEXUS_URL` (default `http://127.0.0.1:7700/api`), `--provider "<label>"` (default `Local Ollama`), `--timeout <s>` (default 240).

Each run gets a **throwaway agent** with only the tools of the task and a grant on the Machine's existing browser/desktop resources. The owner's
approval policies are not touched (a run that needs an approval is recorded as `needs_approval`, not approved). The browser is reset to one blank
tab before each run. Agents are deleted at the end unless `--keep`. The tasks use public pages (example.com, Wikipedia, httpbin.org), so a
failure can also be the site; read a single result as direction, not as precision.

Success is checked on the final answer (regex) and, for click/type tasks, on the **real URL of the browser** read from Chromium's CDP list.

## Results (gemma4:e2b, 4.6B, Ollama, one run per task, 2026-12-03)

| task | before the fixes | after |
|---|---|---|
| g01 read the title | PASS 20 s | PASS 21 s |
| g02 read a link's text | PASS 42 s | PASS 41 s |
| g03 long page (Wikipedia) | PASS 24 s | PASS 35 s |
| g04 click a link | **FAIL** 137 s (30 s click timeouts) | PASS 107 s |
| g05 fill and submit a form | PASS 171 s (30 s timeouts) | PASS 191 s |
| g06 screenshot, describe | PASS 59 s | PASS 58 s |
| g07 desktop, look | PASS 19 s | PASS 22 s |
| g08 desktop, click the address bar and type a URL | **FAIL** (clicked (0,0), "ok") | **FAIL** (looks, then misses the address bar) |
| through the chat (`--via conversation`) | `g06` **failed**: `CONTEXT_WINDOW_EXCEEDED` after one screenshot | `g01`, `g04`, `g06`, `g07` PASS |

6/8 → 7/8. Times are dominated by the model (about 10 to 30 s per step on this machine); the fixes mostly remove wasted steps and 30 s waits.

## Results (qwen3.5-abliterated:9b, 9.7B, 2 runs per task, 2026-12-03)

| task | result | note |
|---|---|---|
| g01 to g04 | 8/8 PASS | 58 to 273 s per run (g04 loses steps to wrong selectors) |
| g05 fill a form | 1/2 | the other run hit the 420 s limit after wrong clicks |
| g06 screenshot, describe | 2/2 with vision on (was 1/2 blind) | blind, it answered from the title and "typical content" |
| g07 desktop, look | 2/2 with vision on (was 0/2 blind) | blind, it answered "Notepad" (it was Chromium) |
| g08 desktop, click and type | 0/2 | it finds the address bar and types, then points outside the 640x360 image |

13/16 with vision on. Slower than the 4B (about 60 to 270 s per task) on this 4 GB GPU. The blind runs are the reason for fixes 8 and 9 below; the files
`before-vision-*` and `g08-after-caption-*` in `reports/` keep those runs.

## What the baseline found (all fixed unless noted)

1. `desktop.mouse` with no `x`/`y` clicked at (0, 0) and answered `ok: click`. Now refused with how to get a position.
2. The agent points at a half-size screenshot, the click landed on the real screen at half the distance. Positions are now converted from the latest screenshot's scale.
3. `browser.read_page` in accessibility mode printed **no element refs**, while `click`/`type` expect them. It now uses Playwright's `ai` mode (`[ref=e12]`).
4. A click or type on a missing element waited 30 s. Now 8 s, with an error that says what to do; `:contains(...)` is accepted as `:has-text(...)`; a `ref` that is not a ref (the model passed the resource name) is refused at once.
5. Bad input got `input must match exactly one schema in oneOf`. Errors now list the accepted fields and the exclusive alternatives. `desktop.keyboard` types `text` when the model also sends `keys` and says what was ignored.
6. The conversation window guard counted the base64 of a screenshot as prompt text, so one screenshot made a chat fail with `CONTEXT_WINDOW_EXCEEDED`. Images now cost a fixed amount, and only the ones actually sent.
7. A removed container left the Machine `failed` forever, and a replaced container left a stale Chromium profile lock (`BROWSER_DOWN`). Both fixed in the environment code and the image.

8. A thinking model on Ollama (qwen3, qwen3.5, gemma4) can put its whole reply in `message.reasoning` and leave `content` empty. The run ended "completed" with no result. With no tool call the reasoning is now the reply.
9. The "sees images" flag was guessed from the model name, so `qwen3.5` ran blind and invented answers. Discovery now reads `capabilities` from Ollama's `/api/show` (the owner's choice still wins).
10. The desktop screenshot now carries a line with its size and the x/y range, an out-of-range click is explained in the screenshot's frame (not the real screen's), and `keys` that spell a word are typed as text.

## Open (what this baseline says to do next)

- **g08 (desktop by pixels) still fails for both models**: the 4B looks at the screen and misses the address bar, the 9B finds it but then gives positions outside the image it was shown (a vision model's coordinates can be in its own resized frame). The harness part is fixed; what is left is localisation, and a normalised 0-1000 grid like the one Gemini and Qwen use would not depend on the image size. Next candidates: an accessibility tree for the desktop (AT-SPI) with element refs, or a coordinate grid on the screenshot. Measure these on `g08` with `--repeat 3`.
- `g04`/`g05` still lose steps to wrong selectors (the model writes `textbox:has-text(...)`); refs are the intended path now.
- Premature "done" with zero tool calls on `g08` (the model asks the owner for coordinates). The spec 004 reminder only fires after a failed or denied action.
- Two models, one to two runs per task: use `--repeat 3` before drawing conclusions. Another 9B-class model with vision would tell whether g08 is the model or the frame.
