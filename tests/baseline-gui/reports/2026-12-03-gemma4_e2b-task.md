# GUI baseline — gemma4:e2b (task)

7/8 passed

| task | result | state | s | steps | calls/failed | tokens in/out | note |
|---|---|---|---|---|---|---|---|
| g01-title | PASS | completed | 21 | 2 | 1/0 | 1619/189 |  |
| g02-link-text | PASS | completed | 41 | 3 | 2/0 | 2751/764 |  |
| g03-long-page | PASS | completed | 35 | 3 | 2/0 | 2998/415 |  |
| g04-click-link | PASS | completed | 107 | 5 | 4/1 | 6466/1294 | browser.click: TOOL_TIMEOUT locator.click: Timeout 8000ms exceeded. The element was not found. Call browser.read_page with mode "accessibility": each element th |
| g05-fill-form | PASS | completed | 191 | 6 | 5/2 | 7969/2411 | browser.type: TOOL_TIMEOUT locator.fill: Timeout 8000ms exceeded. The element was not found. Call browser.read_page with mode "accessibility": each element ther |
| g06-screenshot-describe | PASS | completed | 58 | 3 | 2/0 | 2786/805 |  |
| g07-desktop-look | PASS | completed | 22 | 2 | 1/0 | 1546/381 |  |
| g08-desktop-click-type | FAIL | completed | 91 | 2 | 1/0 | 1887/1308 | final URL about:blank does not match /example\.org/ |
