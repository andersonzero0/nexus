// Spike S2: connects to the Selkies data WebSocket with different tokens and reports acceptance, role and first frames.
import WebSocket from "ws";
const [base, user, pass] = process.argv.slice(2);
const auth = "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");
async function probe(label, token) {
  return new Promise((resolve) => {
    const url = `${base.replace("http", "ws")}/api/websockets${token ? `?token=${token}` : ""}`;
    const ws = new WebSocket(url, ["selkies"], { headers: { Authorization: auth } });
    const frames = [];
    const done = (r) => { try { ws.close(); } catch {} resolve({ label, ...r, frames: frames.slice(0, 4) }); };
    ws.on("unexpected-response", (_q, res) => done({ accepted: false, status: res.statusCode }));
    ws.on("error", (e) => done({ accepted: false, error: e.message }));
    ws.on("message", (d) => { frames.push(String(d).slice(0, 120)); });
    ws.on("open", () => setTimeout(() => done({ accepted: true }), 2500));
    ws.on("close", (code) => { if (!frames.length) done({ accepted: false, closeCode: code }); });
  });
}
for (const [label, token] of [["viewer", "view-token-aaaa"], ["controller", "ctl-token-bbbb"], ["bogus", "nope"], ["none", ""]]) {
  console.log(JSON.stringify(await probe(label, token)));
}
