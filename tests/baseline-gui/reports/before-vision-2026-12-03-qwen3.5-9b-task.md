# GUI baseline — huihui_ai/qwen3.5-abliterated:9b (task)

10/16 passed

| task | result | state | s | steps | calls/failed | tokens in/out | note |
|---|---|---|---|---|---|---|---|
| g01-title | PASS | completed | 63 | 2 | 1/0 | 2127/199 |  |
| g01-title | PASS | completed | 58 | 2 | 1/0 | 2127/174 |  |
| g02-link-text | PASS | completed | 85 | 3 | 2/0 | 3532/250 |  |
| g02-link-text | PASS | completed | 93 | 3 | 2/0 | 3532/256 |  |
| g03-long-page | PASS | completed | 102 | 3 | 2/0 | 3760/304 |  |
| g03-long-page | PASS | completed | 90 | 3 | 2/0 | 3760/274 |  |
| g04-click-link | PASS | completed | 273 | 6 | 5/1 | 10171/835 | browser.click: TOOL_TIMEOUT locator.click: Timeout 8000ms exceeded. The element was not found. Call browser.read_page with mode "accessibility": each element th |
| g04-click-link | PASS | completed | 227 | 8 | 7/2 | 16314/666 | browser.click: TOOL_TIMEOUT locator.click: Timeout 8000ms exceeded. The element was not found. Call browser.read_page with mode "accessibility": each element th |
| g05-fill-form | FAIL | timeout | 421 | 11 | 10/2 | 19568/1187 | state timeout |
| g05-fill-form | PASS | completed | 334 | 8 | 7/2 | 18573/957 | browser.click: TOOL_TIMEOUT locator.click: Timeout 8000ms exceeded. The element was not found. Call browser.read_page with mode "accessibility": each element th |
| g06-screenshot-describe | PASS | completed | 102 | 3 | 2/0 | 3267/296 |  |
| g06-screenshot-describe | FAIL | timeout | 421 | 3 | 2/0 | 2095/413 | state timeout |
| g07-desktop-look | FAIL | completed | 125 | 2 | 1/0 | 1882/392 | answer does not match /chrom/ |
| g07-desktop-look | FAIL | timeout | 421 | 6 | 5/4 | 5323/1315 | state timeout |
| g08-desktop-click-type | FAIL | completed | 192 | 5 | 4/0 | 6846/610 | final URL about:blank does not match /example\.org/ |
| g08-desktop-click-type | FAIL | completed | 230 | 6 | 5/0 | 8326/768 | final URL about:blank does not match /example\.org/ |
