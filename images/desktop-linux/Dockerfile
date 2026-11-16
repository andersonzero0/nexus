# NEXUS Linux desktop template image (T135, ADR-0006). Build with `pnpm images:build desktop-linux`, which supplies
# the bundled env-agent as the named context `agent`. Bases are pinned by tag AND digest (research R7).
# linuxserver base scripts are GPL-3.0, Selkies MPL-2.0 (ADR-0006 §9): the base is used unmodified.
FROM node:24.15.0-slim@sha256:4e6b70dd6cbfc88c8157ba19aa3d9f9cce6ba4703576d55459e45efcbc9c5f5d AS node

FROM ghcr.io/linuxserver/baseimage-selkies:debiantrixie@sha256:8ec2ec5f81bc444643838fe3eea79f0e2ba09f6afff4b6f5b39f3e7cc05efcd1

LABEL org.opencontainers.image.title="NEXUS Linux desktop" \
      org.opencontainers.image.description="Selkies desktop + Chromium + NEXUS env-agent" \
      nexus.template="linux-desktop" \
      nexus.template.version="1.0.0"

ENV TITLE="NEXUS Desktop" \
    HARDEN_DESKTOP=true \
    SELKIES_ENABLE_CLIPBOARD=false \
    SELKIES_FILE_TRANSFERS=none \
    SELKIES_CLIPBOARD_ENABLED=false \
    SELKIES_AUDIO_ENABLED=false \
    SELKIES_MICROPHONE_ENABLED=false \
    SELKIES_WEBCAM_ENABLED=false \
    SELKIES_GAMEPAD_ENABLED=false \
    NEXUS_ENV_AGENT_PORT=7801 \
    NEXUS_CDP_PORT=9222

RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      xfce4 xfce4-terminal chromium xdotool imagemagick x11-utils \
 && apt-get clean && rm -rf /var/lib/apt/lists/*

# The agent is one bundled file; the base image has no Node, so take the (pinned) binary from the official image.
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=agent env-agent.mjs /opt/nexus/env-agent.mjs

COPY root/ /
RUN chmod +x /defaults/startwm.sh /etc/s6-overlay/s6-rc.d/svc-nexus-env-agent/run \
 && chmod 0644 /opt/nexus/env-agent.mjs

# 3000: Selkies (reverse-proxied by the control plane). 7801: env-agent. Neither is published to the host (contract §A).
EXPOSE 3000 7801
