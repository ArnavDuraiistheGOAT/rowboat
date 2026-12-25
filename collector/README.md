# Rowboat Agent Reliability Collector

A separate, persistent collector for Harbor space events. It uses Harbor's authenticated WebSocket stream for durable message events and ephemeral invocation-state updates, and SQLite to retain the data locally across restarts.

## Requirements

- Node.js 22.13+
- A Rowboat member API token with read access to every configured space
- Access to the Harbor organization host

## Setup

From this directory:

```bash
cp .env.example .env
```

Edit `.env` and set `ROWBOAT_TOKEN`. Keep the token private. Do not commit `.env`, paste the token into chat, or use the query-string token option.

Then install and run:

```bash
npm install
npm start
```

The database is created at `DATABASE_PATH` (default: `collector/data/agent-reliability.sqlite`).

In a second terminal, print the current report:

```bash
npm run report
```

## Agent directory and workspace coverage

- The collector records invocations for every agent it sees in every configured space; it does not filter to one agent.
- Add all readable space IDs to `ROWBOAT_SPACE_IDS` as a comma-separated list. The current configuration contains the `general` space only.
- `agents.json` is the local name-to-ID directory used by the report. It currently contains the one registered agent found in the workspace directory check on 2026-12-25: **General Agent**. Newly observed invocation IDs are automatically included and shown as unresolved until their names are added to this file.
- The directory file is intentionally separate from the API token. Update it when agents are added or renamed.
- The current Harbor WebSocket protocol stream supplies invocation agent IDs, but does not itself provide a complete organization-wide agent directory or a list of all spaces. The collector therefore does not claim it has independently discovered agents or spaces outside the configured directory and space IDs.

## What it records

- Durable space events keyed by `spaceId + offset`, with idempotent replay.
- Messages and edits/deletions using the current protocol event names: `message`, `message_edited`, and `message_deleted`.
- Invocation snapshots from `invocation_state` frames. The current protocol nests the invocation at `frame.invocation`; activity is in `frame.activityEntry`.
- Activity entries while they are live, because Harbor does not promise to retain them after terminal transitions.
- Latest invocation snapshots through `GET /v1/spaces/:spaceId/invocations` after each subscription/reconnect, to reconcile ephemeral states missed while offline.

## Metric definitions

- **Operational success rate:** `done / (done + failed)`. Cancelled and refused are reported separately.
- **Average / median / P90 done duration:** `updatedAt - createdAt` for completed `done` invocations only. This is end-to-end elapsed time and includes queue/wait time.
- **Answer accuracy:** intentionally not calculated. A `done` status does not prove an answer is correct. Accuracy needs an explicit evaluator or human-labeled rubric.

The response-message association is heuristic: same space, agent, thread, and invocation time window. The stored `response_match_method` makes this visible; it is not a claim that every agent-authored message is the final answer.

## Recovery behavior

- The collector starts each space at offset 0 on a fresh database, so Harbor replays durable events from the beginning.
- It stores the highest durable offset in the same SQLite transaction as the event.
- On reconnect, it subscribes with the last saved offset. Harbor replays missed durable events.
- Ephemeral invocation states are reconciled from the invocation snapshot endpoint. That endpoint is still a bounded recent snapshot, so it is not a replacement for the durable event log.
- WebSocket ping/pong is handled by `ws`; the collector also applies a 45-second traffic watchdog.


## Local website dashboard

The repository includes a local dashboard backed by the same SQLite database. It does not need a separate database, hosted service, or browser-side Rowboat token.

Keep the collector running in one terminal:

```bash
npm start
```

In a second terminal, from `collector/`, start the dashboard:

```bash
npm run dev
```

Open **http://127.0.0.1:4173**. The dashboard refreshes its read-only API every 10 seconds. It shows workspace totals, status distribution, duration benchmarks, the local agent directory, and recent invocations.

The server binds to `127.0.0.1` by default so it is accessible only from your computer. Set `PORT` to change the port. The dashboard API never returns the Rowboat token. The API exposes response text stored in the local database, so keep the dashboard on your trusted computer.

The website is an initial local dashboard. It does not discover additional Rowboat spaces or organization agents by itself; add accessible space IDs to `ROWBOAT_SPACE_IDS` and maintain `agents.json` as described above.

## Privacy and deployment

Message bodies and agent responses are stored locally in SQLite. Treat the database as potentially sensitive workspace data. The collector logs event types and IDs, not message bodies or tokens.

This is a local-first collector and dashboard, not a hosted multi-user analytics service. Keep both processes running on a trusted machine to collect and view activity.
