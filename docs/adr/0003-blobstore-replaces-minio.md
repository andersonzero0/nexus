# ADR-0003: Replace MinIO with a filesystem `BlobStore`

- **Status**: Accepted (2026-11-16)
- **Source**: research R13; constitution dependency-governance (maintenance check)

## Context
The constitution's initial object-storage choice was MinIO. It failed the maintenance check: the community edition
lost its console (May 2025), stopped publishing binaries/images (October 2025), entered maintenance mode
(December 2025) and the repository was archived as no longer maintained (February 2026).

## Decision
Define a `BlobStore` port with a local filesystem adapter at `$NEXUS_DATA/blobs/<kind>/<yyyy>/<mm>/<id>` for visual
captures, model captures and oversized tool output. Metadata (`sha256`, size, content type, `delete_after`) lives in
the `blobs` table. Writes are write-then-rename; deletes remove the file before the row. An S3-compatible adapter
(`@aws-sdk/client-s3`) is added only when remote hosts enter scope (candidates: SeaweedFS, Garage).

## Consequences
No extra service for a single-user local install; the port keeps the S3 direction open.

## Alternatives rejected
Community MinIO rebuilds (trust/maintenance unverified); RustFS (young); SeaweedFS/Garage now (an extra service with
no first-release benefit, violating "infrastructure not required by the current milestone MUST NOT be built").
