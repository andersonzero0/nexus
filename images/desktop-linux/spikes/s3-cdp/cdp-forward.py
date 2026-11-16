"""Spike stand-in for the env-agent /browser/cdp proxy: TCP forwarder 0.0.0.0:7801 -> 127.0.0.1:9222 (HTTP + WebSocket)."""
import asyncio

async def pipe(r, w):
    try:
        while (d := await r.read(65536)):
            w.write(d); await w.drain()
    finally:
        w.close()

async def handle(cr, cw):
    ur, uw = await asyncio.open_connection("127.0.0.1", 9222)
    await asyncio.gather(pipe(cr, uw), pipe(ur, cw))

async def main():
    s = await asyncio.start_server(handle, "0.0.0.0", 7801)
    async with s:
        await s.serve_forever()

asyncio.run(main())
