// Spike S2: stream only runs while a client is connected (on-demand), and quality settings change the frame rate.
import WebSocket from "ws";
import { execSync } from "node:child_process";
const [base, user, pass, container] = process.argv.slice(2);
const auth = "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");
const cpu = () => execSync(`docker stats --no-stream --format '{{.CPUPerc}}' ${container}`).toString().trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function session(token, settings, ms = 6000) {
  const ws = new WebSocket(`${base.replace("http", "ws")}/api/websockets?token=${token}`, ["selkies"], { headers: { Authorization: auth } });
  let binary = 0, bytes = 0; const text = [];
  ws.on("message", (d, isBinary) => { if (isBinary) { binary++; bytes += d.length; } else if (text.length < 12) text.push(String(d).slice(0, 90)); });
  await new Promise((r) => ws.on("open", r));
  await sleep(500);
  ws.send(`SETTINGS,${JSON.stringify(settings)}`);
  await sleep(300);
  ws.send("START_VIDEO");
  await sleep(ms / 2);
  const cpuWhile = cpu();
  await sleep(ms / 2);
  ws.close();
  return { binaryFrames: binary, fps: +(binary / (ms / 1000)).toFixed(1), kbps: Math.round((bytes * 8) / ms), cpuWhileConnected: cpuWhile, sample: text.slice(0, 5) };
}
console.log("idle before:", cpu());
for (const [label, token, s] of [
  ["viewer default", "view-token-aaaa", { encoder: "x264enc", framerate: 30, video_crf: 25, initialClientWidth: 1280, initialClientHeight: 720 }],
  ["controller low (15fps crf35)", "ctl-token-bbbb", { encoder: "x264enc", framerate: 15, video_crf: 35, initialClientWidth: 1280, initialClientHeight: 720 }],
  ["controller high (60fps crf18)", "ctl-token-bbbb", { encoder: "x264enc", framerate: 60, video_crf: 18, initialClientWidth: 1280, initialClientHeight: 720 }],
]) {
  console.log(label, JSON.stringify(await session(token, s)));
  await sleep(3000);
  console.log("  idle after disconnect:", cpu());
}
