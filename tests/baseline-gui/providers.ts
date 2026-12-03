// Lists the providers, the models the owner's agents use and the model catalog of each provider: NEXUS_PASSPHRASE=... node tests/baseline-gui/providers.ts
import { TestApiClient } from "@nexus/testkit";
const base = process.env["NEXUS_URL"] ?? "http://127.0.0.1:7700/api";
const c = new TestApiClient(base.replace(/\/$/, ""), { origin: new URL(base).origin });
const l = await c.post("/auth/login", { passphrase: process.env["NEXUS_PASSPHRASE"] ?? "" });
if (l.status !== 200 && l.status !== 204) throw new Error(`cannot sign in: ${String(l.status)}`);
const ps = (await c.get<Array<Record<string, unknown>>>("/providers")).body;
for (const p of ps) console.log(String(p["id"]).slice(0, 8), p["kind"], p["label"], p["baseUrl"], p["status"], "external:", p["sendsDataExternally"]);
const ags = (await c.get<{ items?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>>("/agents")).body;
for (const a of Array.isArray(ags) ? ags : ags.items ?? []) console.log("AGENT", a["name"], a["modelId"], String(a["providerCredentialId"]).slice(0, 8));
for (const p of ps) {
  const m = (await c.get<unknown>(`/providers/${String(p["id"])}/models`)).body;
  const ms = (Array.isArray(m) ? m : (m as { items?: unknown[] }).items ?? []) as Array<Record<string, unknown>>;
  console.log("models of", p["label"], ms.length, "vision", ms.filter((x) => x["supportsVision"]).length, "with window", ms.filter((x) => x["contextWindow"]).length);
}
