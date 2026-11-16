// Spike S2: minimal control-plane stand-in. Session cookie required; the proxy (not the browser) holds the container's
// basic-auth password and picks the Selkies session token by mode: /stream/view/** → viewer token, /stream/control/** → controller token.
import http from "node:http";
import { WebSocketServer, WebSocket } from "ws";

const [targetUrl, user, pass, viewTok, ctlTok, port = "7790"] = process.argv.slice(2);
const target = new URL(targetUrl);
const basic = "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");
const SESSION = "nexus_session=good";
const route = (url) => {
  const m = /^\/stream\/(view|control)(\/.*)?$/.exec(url.split("?")[0]);
  return m ? { mode: m[1], rest: (m[2] ?? "/") + (url.includes("?") ? "?" + url.split("?")[1] : "") } : undefined;
};
const authed = (req) => (req.headers.cookie ?? "").includes(SESSION);

const server = http.createServer((req, res) => {
  if (!authed(req)) { res.writeHead(401).end("session required"); return; }
  const r = route(req.url ?? "");
  if (!r) { res.writeHead(404).end(); return; }
  const headers = { ...req.headers, host: target.host, authorization: basic };
  delete headers.cookie;
  const up = http.request({ host: target.hostname, port: target.port, path: r.rest, method: req.method, headers }, (ur) => { res.writeHead(ur.statusCode ?? 502, ur.headers); ur.pipe(res); });
  up.on("error", () => res.writeHead(502).end());
  req.pipe(up);
});

const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  const r = authed(req) && route(req.url ?? "");
  if (!r) { socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n"); socket.destroy(); return; }
  const token = r.mode === "control" ? ctlTok : viewTok;
  const path = r.rest.replace(/([?&])token=[^&]*/, "").replace(/\?$/, "");
  const upstream = new WebSocket(`ws://${target.host}${path}${path.includes("?") ? "&" : "?"}token=${token}`, ["selkies"], { headers: { Authorization: basic } });
  upstream.on("open", () => wss.handleUpgrade(req, socket, head, (client) => {
    client.on("message", (d, bin) => upstream.send(d, { binary: bin }));
    upstream.on("message", (d, bin) => client.send(d, { binary: bin }));
    client.on("close", () => upstream.close()); upstream.on("close", () => client.close());
  }));
  upstream.on("error", (e) => { console.log("upstream error", e.message); socket.destroy(); });
  upstream.on("unexpected-response", (_q, r) => { console.log("upstream rejected", r.statusCode); socket.destroy(); });
  upstream.on("close", (c) => console.log("upstream close", c));
});
server.listen(Number(port), "127.0.0.1", () => console.log("proxy up"));
