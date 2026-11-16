import WebSocket from "ws";
const base = "http://127.0.0.1:7790";
const get = async (p, cookie) => (await fetch(base + p, { headers: cookie ? { cookie } : {} })).status;
console.log("http no session:", await get("/stream/view/"), "| with session:", await get("/stream/view/", "nexus_session=good"), "| /api/status:", await get("/stream/view/api/status", "nexus_session=good"));
const ws = (path, cookie) => new Promise((resolve) => {
  const s = new WebSocket("ws://127.0.0.1:7790" + path, ["selkies"], { headers: cookie ? { cookie } : {} });
  s.on("unexpected-response", (_q, r) => resolve(`rejected ${r.statusCode}`));
  s.on("error", (e) => resolve("error " + e.message));
  s.on("message", (d) => { const t = String(d); if (t.startsWith("AUTH_SUCCESS") || t.startsWith("MK_ACCESS")) { s.__m = (s.__m ?? "") + t + " | "; if (t.startsWith("MK_ACCESS")) { resolve(s.__m); s.close(); } } });
});
console.log("ws view:", await ws("/stream/view/api/websockets", "nexus_session=good"));
await new Promise((r) => setTimeout(r, 3000));
console.log("ws control:", await ws("/stream/control/api/websockets", "nexus_session=good"));
await new Promise((r) => setTimeout(r, 3000));
console.log("ws no session:", await ws("/stream/control/api/websockets"));
await new Promise((r) => setTimeout(r, 3000));
console.log("ws browser-supplied token ignored:", await ws("/stream/view/api/websockets?token=ctl-token-bbbb", "nexus_session=good"));
