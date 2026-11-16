# ADR-0007: Permission enforcement at a single Tool Gateway

- **Status**: Accepted (2026-11-16)
- **Source**: research R11; constitution Principles I, III, VIII (non-negotiable)

## Decision
The control-plane **Tool Gateway** is the single enforcement point. Every tool call goes
`requested → authorize → (approval?) → execute via adapter → confirmed result`. Adapters are invocable only
through the gateway (module boundary + dependency-cruiser rule).

- Authorization is a pure function in `packages/domain/src/permissions`:
  `authorize(operation, grants, policies, resourceState, executionState) → allow | deny(reason) | require_approval(policy) | hold(reason)`.
  Default deny. Grants are read from Postgres on **every** call; nothing is cached, so revocation applies to the next
  operation.
- No tool or internal-API route can change permissions, policies, credentials, agent configuration, environments or
  resources (route allowlist + tests).
- Approval requests are persisted with masked parameters and executed by the control plane with exactly the
  approved parameters after re-authorization; expiry resolves as rejection.
- Grants, revocations, approval decisions, denials and every authorized resource operation write append-only audit
  records.

## Alternatives rejected
A policy engine (OPA/Cedar): the rule set is small and a typed pure function is easier to test exhaustively;
revisit when multi-user/RBAC arrives.
