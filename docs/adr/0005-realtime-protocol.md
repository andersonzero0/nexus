# ADR-0005: Topic-multiplexed WebSocket with sequence backfill

- **Status**: Accepted (2026-11-16)
- **Source**: research R6; constitution Principles VI, VII

## Decision
One authenticated endpoint `GET /api/ws` (library `ws` via the NestJS `WsAdapter`) multiplexes topics
(`execution:<id>`, `executions`, `approvals`, `dashboard`, `environments`, `resources`). Clients send
`subscribe {topic, afterSeq}`; the server replays persisted events with `seq > afterSeq` from Postgres, sends
`backfill_complete`, then streams live events de-duplicated by `seq`. Every frame is a Zod-validated envelope
(`contracts/websocket-protocol.md`). Clients reconnect with exponential backoff (0.5 s to 10 s with jitter) and
resubscribe with their last `seq`. Server ping every 15 s; 45 s of silence closes the socket (`4408`); at most 200
subscriptions per connection (`4429`).

## Rationale
The live channel is never the only source of history: gap-free sequence numbers in the durable store make
disconnects recoverable. Socket.IO adds rooms/fallbacks NEXUS does not need and a non-standard protocol; SSE is
one-way while the constitution names WebSocket.
