# OBEDIENT Embedded Finance — isolated preview simulator

This module is **fictional, read-only and simulation-only**. It does not connect to banking, payment providers, real Ronda data, debt collection, credit decisioning, or production systems. Money amounts are integer BRL centavos.

## Implemented components
- `cash-flow.ts` computes projected liquidity and reserve shortfall using validated non-negative integer amounts.
- `ronda.ts` provides hard-coded fictional restaurant figures. No network or private data is accessed.
- `authorized-tools.ts` dispatches two simulation-only tools: `finance.cash_flow.preview` and `finance.ronda.preview`.
- `mcp.ts` handles an in-process JSON-RPC subset: `initialize`, `ping`, `tools/list`, `tools/call`. It does not expose a standalone compliant MCP network server.
- `gateway.ts` matches a single JSON-RPC request to an approved SHA-256 digest and demands an authenticated host-supplied principal with `finance:simulate` scope.
- `grant-store.ts` holds short-lived, hashed, single-use grant tokens **in process**. This demo is not safe as a distributed session store.
- `http-preview.ts` provides an opt-in HTTP request handler with bounded JSON inputs and bearer tokens; it is not mounted on a production route.
- `preview-session.ts` composes preview grant issuance and consumption. Grant issuance must be called **only by a trusted host after human approval**, never directly from a public endpoint.
- `preview-view.ts` returns a static, read-only Portuguese HTML view of the fictional Ronda forecast. No approval control, form, browser script or token is included.
- `crew_runtime/` and the TypeScript crew bridge are experimental isolated agent execution components; passing CI does **not** establish that the Python runtime was launched successfully in a deployed host.

## Safety and deployment boundaries
The host must authenticate each principal, verify real human approval, audit grant issuance and consumption, prevent cross-user grants, and implement per-principal rate limits before exposing this service beyond isolated preview. Do not accept identity or approval flags from request bodies. Use transactional shared storage for grants before multiple replicas; in-memory single-use semantics apply to only one process. Serve over HTTPS with network authentication and CSRF/origin protections as applicable. Do not provide production credentials or financial integrations.

No real money movement, lending decision, credit offer, transfer, or deployment to production is authorized.

## Validation
Run `npm run check` at repository root under Node 22, then inspect the GitHub Actions workflow for this PR. Unit tests validate simulations, grants, JSON-RPC dispatch, HTTP preview and the static view. An automated passing CI is **not** proof of deployed homologation or a live CrewAI workflow.

## Remaining acceptance criteria
1. Mount the preview HTTP handler in an isolated authenticated host with audit logging and safe grant issuance.
2. Complete a real isolated CrewAI runtime smoke test, dependency vulnerability audit, and documented installation.
3. Integrate the read-only finance panel into the actual OBEDIENT app without exposing approvals or tokens.
4. Perform end-to-end authenticated MCP protocol and preview tests in homologation; record URL, test results and build SHA.
5. Keep all production routes, real transactions and external financial systems untouched.
