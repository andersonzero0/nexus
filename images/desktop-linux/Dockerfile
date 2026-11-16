# Prototype NEXUS desktop image (T020) for spikes S2–S4; finalized in T135.
# Base pinned by tag AND digest (research R7). linuxserver scripts are GPL-3.0, Selkies MPL-2.0 (ADR-0006).
FROM ghcr.io/linuxserver/baseimage-selkies:debiantrixie@sha256:8ec2ec5f81bc444643838fe3eea79f0e2ba09f6afff4b6f5b39f3e7cc05efcd1

ENV TITLE="NEXUS Desktop"

RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      xfce4 xfce4-terminal chromium xdotool imagemagick x11-utils \
 && apt-get clean && rm -rf /var/lib/apt/lists/*

COPY root/ /
RUN chmod +x /defaults/startwm.sh

EXPOSE 3000
