# Agent reliability dashboard

## Current implementation

The organization-level **Agent reliability** page is available from the Spaces navigation. It reads invocation records from each space the current member can access and presents:

- Total recorded invocations and current waiting/active counts.
- Completion and failure rates for resolved invocations.
- Per-agent comparisons, including average time from creation to last update for resolved records.
- A searchable task-history table with filters for active, resolved, failed, cancelled, and refused outcomes.
- Simple observations derived from the visible records.

The page also includes a live workspace agent directory sourced from the organization roster. It includes active agents even when they have no invocation history, supports searching by agent name, kind, and owner, and opens each agent's existing Rowboat profile view through the same `AgentsDialog` flow used by the Agents page. It excludes removed/deactivated agents, retired system agents, and space-connection members, matching the actual Agents page.

The page uses the existing `spaces:listInvocations` IPC/API rather than introducing a second source of truth. The public GitHub Pages preview is intentionally static sample data; it does not expose or fetch private workspace rosters or invocation records.

## Metric definitions

- **Resolved** means `done`, `failed`, or `cancelled`. Refused invocations are excluded because they were not delivered to an agent.
- **Completion rate** = done / (done + failed + cancelled).
- **Failure rate** = failed / (done + failed + cancelled).
- **Average resolution time** = average of `updatedAt - createdAt` for resolved invocations. This includes queue and waiting time; it is not pure execution time.
- **Active** includes queued, pending, working, and waiting states.

A successful invocation is not proof that its output is correct. This dashboard does not claim to measure answer quality.

## Data and limitations

Harbor persists the current invocation record in its database, but the space-listing API currently returns only the newest 100 records per space. The dashboard therefore represents a recent-activity snapshot, not lifetime analytics. The agent directory is organization-roster based, but invocation metrics cover only spaces the current member can access; the current implementation does not claim to include private direct-message spaces.

The detailed invocation activity timeline is held in process memory and is not a durable event log. The current record also does not preserve every historical state transition as a separate analytics event. Consequently, exact per-phase durations, approval-decision rates, token/cost totals, task difficulty, and user satisfaction cannot be calculated reliably from this page yet.

## Next engineering steps

1. Add a bounded, cursor-paginated invocation history query so analytics can read older persisted records without loading an unbounded result.
2. Add an append-only invocation-transition record written in the same transaction as each state update. Keep organization and space scoping in the storage query.
3. Expose a read-only analytics API with the same space-read authorization as the existing invocation listing.
4. Add durable approval-decision events and link them to invocations.
5. Add tests for pagination, organization isolation, transition ordering, duplicate updates, and restart durability.
6. Only add quality/cost metrics when the connector reports trustworthy, consistently defined measurements.

## Local verification

Build Harbor before installing/running the desktop app, following the repository's `AGENTS.md` instructions. Use the seeded local Harbor development server and synthetic test data; do not use production credentials or real user conversations for tests.
