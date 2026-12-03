#!/usr/bin/env bash
# Chromium runs visibly on the Selkies display; CDP is bound to loopback only (the env-agent proxies it).
# CHROMIUM_FLAGS lets spike S3 compare sandbox settings (default: sandbox ON, i.e. no --no-sandbox).
# The profile is on the persistent home volume: after the container is replaced it still holds a lock naming the old
# container (hostname-pid). Chromium would refuse to open it and wait on an invisible dialog, so clear it first.
rm -f /config/.chromium/SingletonLock /config/.chromium/SingletonSocket /config/.chromium/SingletonCookie
/usr/bin/chromium \
  --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 \
  --user-data-dir=/config/.chromium --no-first-run --no-default-browser-check \
  --proxy-server=http://127.0.0.1:8899 --proxy-bypass-list="<-loopback>" \
  ${CHROMIUM_FLAGS:-} about:blank >/tmp/chromium.log 2>&1 &
exec dbus-launch --exit-with-session /usr/bin/xfce4-session
