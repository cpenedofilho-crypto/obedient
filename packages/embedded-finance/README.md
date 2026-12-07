# OBEDIENT Embedded Finance — isolated simulator

Experimental simulation-only service. **No real banking, payment, debt collection, Ronda API or credit decisioning integrations.** All amounts are integer Brazilian centavos.

## Controls
- The dispatcher requires a non-empty principal ID, the `finance:simulate` scope and explicit `approvedByHuman: true` on every call. This is an internal authorization gate only, **not** an authentication or production-grade MCP server.
- Both tools produce simulations and cannot move money.
- The Ronda adapter uses hard-coded fictional figures, never credentials or external endpoints.
- Neither the cash-flow model nor its output represents financial advice or a credit recommendation.

## Available tools (prototype dispatcher)
- `finance.cash_flow.preview` — forecast projected balance and reserve shortfall.
- `finance.ronda.preview` — retrieve a fictional restaurant scenario.

## Validation
Run `npm run check` at repository root. CI on the PR validates Node 22 typecheck, tests, license checks, and other project gates.

## Remaining milestones
Wire a standards-compliant MCP transport with authenticated principal/authorization, implement separate CrewAI adapter and OBEDIENT UI, add integration tests, and validate in an isolated homologation environment. Do not deploy to production.
