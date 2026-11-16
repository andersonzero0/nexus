# Contract: Environment Runtime, Template Manifest, and In-Container `env-agent`

Two interfaces:
- **A.** Control Plane → Environment Runtime (`apps/environment-runtime`, sole Docker-socket holder).
- **B.** Control-plane resource adapters → `env-agent` inside each desktop container.
Plus **C.** the template manifest schema. Schemas: `packages/contracts/src/environments/*`.

---

## A. Environment Runtime API

Transport: HTTP over Unix socket `$NEXUS_DATA/run/env-runtime.sock` (mode `0600`) ·
Auth: `Authorization: Bearer <envRuntimeToken>` (held by the control plane only; the agent runtime never
receives it) · Base `/v1`.

| Method | Path | Request | Response |
|---|---|---|---|
| GET | `/capacity` | — | `{ cpuCoresTotal, cpuCoresReserved, memoryMbTotal, memoryMbAvailable, memoryMbReserved }` |
| GET | `/templates/:key/image` | — | `{ status: "missing"\|"building"\|"ready"\|"failed", digest?, error? }` |
| POST | `/templates/:key/image/prepare` | — | `202`; progress via `/events` |
| POST | `/environments` | `EnvironmentCreate` | `201 { containerId, networkId }` · `409 CAPACITY_INSUFFICIENT { requested, available }` · `424 TEMPLATE_UNAVAILABLE` |
| POST | `/environments/:id/start` | — | `200 { endpoints: EnvEndpoints }` (after env-agent `/health` is ready, timeout 90 s) |
| POST | `/environments/:id/stop` | `{ timeoutS?: 20 }` | `204` |
| POST | `/environments/:id/restart` | — | `200 { endpoints }` |
| DELETE | `/environments/:id` | — | `204` (container, network, volume removed) |
| GET | `/environments/:id/status` | — | `{ state: "created"\|"running"\|"exited"\|"dead"\|"missing", exitCode?, oomKilled? }` |
| GET | `/environments/:id/stats` | — | `{ cpuPercent, memoryBytes, memoryLimitBytes, at }` |
| GET | `/environments/:id/logs` | `?tail=500` | `{ lines: string[] }` (control plane redacts) |
| GET | `/events` | — | SSE stream: `{ environmentId, kind: "died"\|"oom"\|"started"\|"stopped"\|"health_failed"\|"image_progress", detail }` |

```ts
type EnvironmentCreate = {
  id: string;                         // NEXUS environment id (labels: nexus.environment=<id>)
  templateKey: string;
  cpuCores: number; memoryMb: number;
  resolution?: { width: number; height: number };
  secrets: { envAgentToken: string; streamPassword: string; streamMasterToken: string }; // passed as container env; never logged
};

type EnvEndpoints = {
  envAgentUrl: string;                // http://<containerIp>:7801
  streamUrl: string;                  // http://<containerIp>:3000 (Selkies nginx)
};
```

**Container invariants** (verified by `tests/security/isolation`):
- Network: own bridge `nexus-env-<id>`; no published ports; no connection to `nexus-core`.
- No Docker socket, no host bind mounts; named volume for `/config` (home) only.
- `CapDrop: ALL` + minimal adds required by the base image's init; `SecurityOpt: no-new-privileges`;
  default seccomp/AppArmor; `PidsLimit`; `NanoCpus`, `Memory`, `MemorySwap = Memory`; `ShmSize ≥ 1 GB`.
- Env: `HARDEN_DESKTOP=true`, `SELKIES_ENABLE_CLIPBOARD=false`, `SELKIES_FILE_TRANSFERS=none`,
  audio/webcam/microphone/gamepad disabled, `CUSTOM_USER`/`PASSWORD`, `SELKIES_MASTER_TOKEN`.
- The environment runtime refuses any request to mount paths, publish ports, join other networks, or
  change these settings — there is no API surface for it.

---

## B. `env-agent` API (inside the desktop container)

Listens on `0.0.0.0:7801` inside the container (reachable only on the environment's own network) ·
Auth: `Authorization: Bearer <envAgentToken>` on every request, constant-time compare · Requests and
responses zod-validated · All coordinates are in screen pixels of the configured resolution.

| Method | Path | Request | Response |
|---|---|---|---|
| GET | `/health` | — | `{ ready: bool, display: ":1", resolution, chromium: "running"\|"starting"\|"down" }` |
| POST | `/desktop/screenshot` | `{ format?: "webp"\|"png", scale?: 0.25..1 }` | binary image + headers `X-Width`, `X-Height` |
| GET | `/desktop/cursor` | — | `{ x, y }` |
| POST | `/desktop/input` | `DesktopInput` | `{ ok: true, cursor: {x,y} }` |
| WS | `/browser/cdp` | — | bidirectional proxy to Chromium CDP at `127.0.0.1:9222` (used by Playwright `connectOverCDP`) |
| POST | `/browser/ensure` | — | `{ status }` (starts Chromium on the display if not running) |
| POST | `/fs/list` · `/fs/read` · `/fs/write` · `/fs/delete` (M2) | `{ path, ... }` confined to `/config/workspace` | file ops for env `filesystem` resource |
| POST | `/terminal/exec` (M2) | `{ command, args[], cwd, timeoutS }` | `{ exitCode, stdout, stderr, truncated }` for env `terminal` resource |

```ts
type DesktopInput =
  | { action: "move"; x: number; y: number }
  | { action: "click"; x: number; y: number; button?: "left"|"right"|"middle"; count?: 1|2|3 }
  | { action: "drag"; from: {x:number;y:number}; to: {x:number;y:number} }
  | { action: "scroll"; x: number; y: number; dx: number; dy: number }
  | { action: "key"; keys: string[] }          // xdotool key names, e.g. ["ctrl","l"]
  | { action: "type"; text: string; delayMs?: number };
```

Implementation: `xdotool` against the Selkies X display; screenshots via X11 capture, encoded WebP.
Rate-limited (≤ 50 input actions/s); input bounded to the screen; text length ≤ 10,000 chars.

---

## C. Template manifest (`TemplateManifest`)

Stored in `environment_templates.manifest`; versioned with the image.

```ts
type TemplateManifest = {
  key: "linux-desktop";
  version: string;                         // e.g., "1.0.0"
  image: { ref: string; digest: string; base: "ghcr.io/linuxserver/baseimage-selkies:<distroTag>@sha256:..." };
  params: {
    cpuCores: { min: 1; max: 8; default: 2 };
    memoryMb: { min: 2048; max: 16384; default: 4096 };
    resolution: { allowed: Array<{width:number;height:number}>; default: { width: 1280; height: 720 } };
  };
  exposes: Array<{
    type: "desktop" | "browser" | "terminal" | "filesystem";
    name: string;                          // suffix for resource name, e.g. "Desktop", "Browser"
    exclusive: boolean;
    capabilities: string[];                // keys from the capability catalog
    milestone: "M1" | "M2";
  }>;
};
```

First template (`linux-desktop` 1.0.0) exposes `desktop` (M1), `browser` (M1), `terminal` (M2),
`filesystem` (M2, root `/config/workspace`).
