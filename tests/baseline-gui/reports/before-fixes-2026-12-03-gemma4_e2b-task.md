# GUI baseline — gemma4:e2b (task) — BEFORE the input fixes (2026-12-03)

6/8 passed (transcribed from the console of the first full run; the original report file was overwritten by an empty run)

| task | result | state | s | steps | calls/failed | tokens in/out | note |
|---|---|---|---|---|---|---|---|
| g01-title | PASS | completed | 20 | 2 | 1/0 | 1619/202 |  |
| g02-link-text | PASS | completed | 42 | 3 | 2/0 | 2751/712 |  |
| g03-long-page | PASS | completed | 24 | 3 | 2/0 | 2997/436 |  |
| g04-click-link | FAIL | completed | 137 | 5 | 3/1 | 6026/1534 | browser.click TOOL_TIMEOUT 30000 ms (selector `a:contains(...)`, ref "browser") |
| g05-fill-form | PASS | completed | 171 | 6 | 5/2 | 7692/1762 | browser.type TOOL_TIMEOUT 30000 ms |
| g06-screenshot-describe | PASS | completed | 59 | 3 | 2/0 | 2786/810 |  |
| g07-desktop-look | PASS | completed | 19 | 2 | 1/0 | 1546/327 |  |
| g08-desktop-click-type | FAIL | completed | 105 | 5 | 4/0 | 5101/1622 | clicked (0,0) with no x/y and got "ok: click"; final URL about:blank |
