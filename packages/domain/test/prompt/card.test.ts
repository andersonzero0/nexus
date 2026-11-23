import { describeResourceType, RESOURCE_DESCRIPTIONS } from "@nexus/contracts";
import { describe, expect, it } from "vitest";
import { assemblePrompt, CARD_HEADER, cardReductionStep, compareNames, estimateTokens, fitCard, renderCard, type CardEntry } from "../../src/prompt/index.js";

const HEADER =
  'Where you work. The owner refers to these by the names below. Each name is one of YOUR machines or resources, never a web page, a file or a search term: act on it with your tools, never look it up on the web. Pass the name in the tool\'s "resource" field.';

const desktop = (over: Partial<CardEntry> = {}): CardEntry => ({ name: "Main", type: "desktop", machineName: "Main", ...over });

describe("resource card (contracts/prompt-layers.md §4)", () => {
  it("is null when the agent has no resources (the instructions stay exactly as written)", () => {
    expect(renderCard([])).toBeNull();
    expect(fitCard([]).needsResourcesList).toBe(false);
  });

  it("header is byte-exact and includes the FR-029 statement and the field instruction", () => {
    expect(CARD_HEADER).toBe(HEADER);
    expect(renderCard([desktop()])?.split("\n")[0]).toBe(HEADER);
    expect(HEADER).toContain("never a web page, a file or a search term");
    expect(HEADER).toContain('Pass the name in the tool\'s "resource" field.');
  });

  it("groups by machine, one line per resource: name, type label, generic description, closing period", () => {
    const text = renderCard([
      desktop({ name: "Desktop" }),
      desktop({ name: "Browser", type: "browser" }),
      desktop({ name: "Terminal", type: "terminal" }),
    ]);
    expect(text).toBe(
      [
        HEADER,
        'Machine "Main":',
        `- "Browser" (browser): ${RESOURCE_DESCRIPTIONS.browser.line}.`,
        `- "Desktop" (desktop): ${RESOURCE_DESCRIPTIONS.desktop.line}.`,
        `- "Terminal" (terminal): ${RESOURCE_DESCRIPTIONS.terminal.line}.`,
      ].join("\n"),
    );
  });

  it("orders machines by name, then resources by name, then stand-alone ones by name (code-point compare after NFC)", () => {
    const text = renderCard([
      { name: "Docs", type: "host_filesystem", machineName: null },
      desktop({ name: "Zed", machineName: "Beta" }),
      desktop({ name: "Alpha", machineName: "Beta" }),
      desktop({ name: "Only", machineName: "Alpha" }),
      { name: "Billing", type: "mcp_server", machineName: null },
    ]) ?? "";
    const order = [...text.matchAll(/^(Machine "[^"]+":|Not on a machine:|- "[^"]+")/gm)].map((m) => m[1]);
    expect(order).toEqual(['Machine "Alpha":', '- "Only"', 'Machine "Beta":', '- "Alpha"', '- "Zed"', "Not on a machine:", '- "Billing"', '- "Docs"']);
    expect(compareNames("a", "B")).toBeGreaterThan(0); // code points: "a" (97) after "B" (66)
    expect(compareNames("é", "é")).toBe(0); // NFC equal
  });

  it("an owner note follows the description on its own line", () => {
    const text = renderCard([{ name: "Docs", type: "host_filesystem", machineName: null, ownerNote: "use for invoices only" }]) ?? "";
    expect(text).toContain(`- "Docs" (host folder): ${RESOURCE_DESCRIPTIONS.host_filesystem.line}. Owner note: use for invoices only`);
  });

  it("an integration uses `server says` with up to 3 main tools alphabetical, only with the switch on and a derived line", () => {
    const base: CardEntry = { name: "Billing", type: "mcp_server", machineName: null };
    const on = renderCard([{ ...base, ownerNote: "invoices only", integration: { derivedLine: "Manages invoices and customers.", useServerDescription: true, mainTools: ["zeta", "alpha", "mid", "extra"] } }]) ?? "";
    expect(on).toContain('- "Billing" (integration): server says: "Manages invoices and customers." Main tools: alpha, extra, mid. Owner note: invoices only');
    const off = renderCard([{ ...base, integration: { derivedLine: "Manages invoices and customers.", useServerDescription: false, mainTools: ["a"] } }]) ?? "";
    expect(off).toContain(`- "Billing" (integration): ${RESOURCE_DESCRIPTIONS.mcp_server.line}.`);
    expect(off).not.toContain("server says");
    expect(off).not.toContain("Main tools");
    const none = renderCard([{ ...base, integration: { derivedLine: null, useServerDescription: true, mainTools: [] } }]) ?? "";
    expect(none).not.toContain("server says");
  });

  it("every supported resource type has a label and line", () => {
    for (const t of ["desktop", "browser", "terminal", "filesystem", "host_filesystem", "host_terminal", "mcp_server"]) {
      expect(describeResourceType(t).line.length).toBeGreaterThan(10);
    }
    expect(describeResourceType("future_type").label).toBe("future type");
  });
});

describe("budget ≤ 400 tokens (R20)", () => {
  const many = (n: number, note?: string): CardEntry[] =>
    Array.from({ length: n }, (_, i) => ({ name: `Resource ${String(i).padStart(3, "0")}`, type: i % 2 === 0 ? "filesystem" : "terminal", machineName: `Machine ${String(i % 4)}`, ...(note ? { ownerNote: note } : {}) }));

  it("a small card is unchanged and stays whole", () => {
    const r = fitCard(many(3));
    expect(r.reductions).toEqual([]);
    expect(r.dropped).toBe(0);
    expect(r.needsResourcesList).toBe(false);
  });

  it("shortens descriptions first (80, then 40), cutting at a word with an ellipsis", () => {
    const r = fitCard(many(18));
    expect(r.tokens).toBeLessThanOrEqual(400);
    expect(r.reductions).toContain("card_descriptions_shortened");
    expect(r.text).toContain("…");
  });

  it("with 40 resources the card fits, entries are cut from the END, and a closing line says how many are not listed", () => {
    const r = fitCard(many(40));
    expect(r.tokens).toBeLessThanOrEqual(400);
    expect(r.needsResourcesList).toBe(true);
    expect(r.dropped).toBeGreaterThan(0);
    const text = r.text ?? "";
    expect(text.endsWith(`(${String(r.dropped)} more resources are not listed. Call resources.list to see them.)`)).toBe(true);
    expect(text).toContain('"Resource 000"');
    expect(text).not.toContain('"Resource 039"'); // the last in the stable order goes first
    expect(r.reductions).toContain(`card_entries_dropped:${String(r.dropped)}`);
  });

  it("long owner notes are cut to 100 chars only after the descriptions were shortened", () => {
    const note = "n".repeat(200);
    const r = fitCard(many(6, note));
    expect(r.text).not.toContain("n".repeat(120));
  });

  it("is deterministic", () => {
    const entries = many(40);
    expect(fitCard(entries)).toEqual(fitCard([...entries].reverse()));
  });

  it("the assembler can shrink the card further under window pressure", () => {
    const entries = many(12);
    const card = fitCard(entries).text;
    const r = assemblePrompt({
      base: null, card, memory: null, instructions: "x".repeat(900), tools: { sent: [], leftOut: [], aids: [] },
      window: { tokens: 700, source: "provider" }, firstUserEntry: "hi", reductionSteps: [cardReductionStep(entries)],
    });
    expect(r.reductions.length).toBeGreaterThan(0);
    expect(estimateTokens(r.card ?? "")).toBeLessThan(estimateTokens(card ?? ""));
    expect(r.system.endsWith("x".repeat(900))).toBe(true);
  });
});
