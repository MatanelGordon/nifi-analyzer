# Plan: nifi-workbench

**Status:** complete
**Created:** 2026-12-14   **Base branch:** dev (from feat/restore-provenance)

## Goal

NiFi Analyzer fails on a clustered NiFi at work, looks like a form with a terminal,
and can only hand back a database file. When this is done:

1. An analysis of a clustered, partly unreadable or slow NiFi finishes and says what
   it could not read, instead of aborting or silently losing data.
2. The web UI looks and behaves like NiFi: canvas, status bar, breadcrumbs, and the
   findings shown on top of the flow.
3. An AI client can explore the flow and, with a person's approval, start, stop,
   enable, disable, create groups, import from buckets and draw connections.

Success signal: the e2e suite passes against real NiFi 1.28, NiFi 2.2 and a two-node
cluster, from the production Docker image with no outside network.

## Out of scope

- Login methods other than username and password (plus unsecured NiFi).
- Deleting components, emptying queues, editing processor properties, creating
  processors.
- Storing credentials on disk.
- Merging to `main` or pushing.

## Background

- `b6086da` removed provenance after a crash at work; `3d898db` restored it with a
  fix aimed at foreign keys. Reproduced cause: ADR-0002.
- No tests exist. Baseline: `pnpm build` is the only check.
- Runs in Docker with no internet access. The image is built elsewhere and carried in.
- NiFi 1.x and 2.x are both supported; the version at work is unknown.

## Approach

One container, one Node process: Express serves the web UI, a JSON API and `/mcp`.
Code is split by feature, not by layer.

- **Analyses are background jobs that the browser polls.** One long request dies in
  proxies and browsers. Polling needs no WebSocket support, so `socket.io` goes away.
- **Every read is best-effort.** A failed component becomes a `collection_issues`
  row and the run continues. Only failing to log in or to read the starting group
  ends it.
- **Provenance is paged** newest to oldest, polling with summaries and fetching the
  events once, so no single response holds 100,000 events.
- **MCP runs in the same process** so approvals, sessions and analyses are shared.
  `nifi-mcp` is a thin stdio-to-HTTP bridge for clients that only speak stdio.

Rejected: an existing Python NiFi MCP server (second runtime, no enforced approval);
SSE or WebSocket progress (proxies); a component library for the UI (would not look
like NiFi).

## Architecture

| Area | Responsibility |
|---|---|
| `src/nifi/` | Talks to the NiFi REST API. Login, retry, version differences, readable errors. Knows nothing about the app. |
| `src/analysis/` | Collector, SQLite schema, jobs, findings, read-only SQL runner. |
| `src/changes/` | Change steps, plan (describe), approval store, execution. The only caller of NiFi mutations. |
| `src/mcp/` | MCP tools, HTTP endpoint, stdio bridge. |
| `src/server/` | Sessions, JSON API, static files. |
| `src/shared/api.ts` | Types shared by the API and the web UI. |
| `web/` | React UI, built to `dist/web`. |
| `test/` | Unit and integration tests against a fake NiFi; `test/e2e` against real ones. |

Identity is `(NiFi URL, username)`. A browser session and an MCP token both point at
a connection with that identity; approvals are matched on it.

## File map

| Path | Change | Phase | Owner |
|---|---|---|---|
| `package.json`, `pnpm-lock.yaml`, `tsconfig*.json`, `vite.config.ts`, `vitest.config.ts` | deps, build, test setup | 1 | foundation |
| `src/config.ts`, `src/cli.ts`, `src/shared/**` | typed config, CLI, API contract | 1 | foundation |
| `src/nifi/**` | client, reads, mutations | 1 | foundation |
| `src/analysis/**` | collector, DB, jobs, findings, SQL | 1 | foundation |
| `src/server/**` | sessions, API | 1 | foundation |
| `test/fake-nifi/**`, `test/nifi/**`, `test/analysis/**`, `test/server/**` | harness and tests | 1 | foundation |
| `src/changes/**`, `test/changes/**` | change engine and approvals | 2 | p2-mcp |
| `src/mcp/**`, `test/mcp/**` | tools, endpoint, bridge | 2 | p2-mcp |
| `web/**` | UI | 2 | p2-web |
| `test/e2e/**` | real NiFi environments and tests | 1 | foundation |
| `Dockerfile`, `.dockerignore`, `docker-compose.yml`, `scripts/**`, `README.md`, `llm.md`, `docs/**` | packaging, docs | 3 | integration |

## Test strategy

### Critical-path tests

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e   # needs Docker; starts and removes its own NiFi containers
```

### Edge cases

| Case | Axis | Status |
|---|---|---|
| Cluster event ids `<nodeId><n>`, same number on two nodes | malformed | covered |
| Processor without `component` (no read permission) | absence | covered |
| Event times in `IST`, `CET` and similar zones | time | covered |
| Empty group; root with no processors | cardinality | covered |
| More events than one page; many events in the same second | scale | covered |
| Token expires mid-run; 401 from another node | time | covered |
| 503/429/connection reset on a read; permanent 500 on one processor | failure | covered |
| Wrong password; wrong URL; NiFi rejects the host name; unsecured NiFi | failure | covered |
| URL pasted with `/nifi`, `/nifi/`, `#/...`, context path | malformed | covered |
| Cancel during a run; two runs at once | concurrency | covered |
| SQL console: write, `ATTACH`, endless query, huge result | malformed | covered |
| Approval: wrong user, expired, approved twice, client without prompts | concurrency | covered |
| Component changed between plan and approval | concurrency | covered — fresh revision at run time |
| Plan fails half way | failure | covered — stops and reports what was done |
| Ambiguous or unknown component name | malformed | covered |
| Daylight-saving change inside the provenance window | time | out of scope — up to 1 h off for older events |

### Coverage

80% lines overall. `src/nifi`, `src/analysis`, `src/changes` by unit and fake-NiFi
integration tests; the UI by type checks plus a driven browser check, not unit tests.

## Definition of done

README and `llm.md` match the schema, UI checked in a
browser in light and dark themes, work committed on `dev`, nothing pushed.

## Risks and unknowns

- Version differences in the registry and parameter APIs → settled by the e2e run.
- NiFi's order of provenance results → see the amendment on paging.
- Work image architecture unknown → build `linux/amd64` by default, allow override.

## Decisions

- ADR-0001 — human approval for changes
- ADR-0002 — provenance keys
- ADR-0003 — the MCP server in its own repository

## Amendments

- 2026-12-14 — Paging of provenance: the first version assumed that a full page holds the
  newest events. NiFi 1.28, 2.2 and a cluster return the oldest ones, so everything beyond
  the first page was lost. `src/nifi/provenance.ts` now walks the time line backwards in
  spans and only trusts pages that are not full.
- 2026-12-14 — The SQL console runs in a child process (`src/analysis/sql-process.mjs`), because
  SQLite cannot be interrupted from the same thread. `scripts/copy-assets.mjs` copies it to `dist`.
- 2026-12-14 — Waiting times are measured through ports and funnels, not only between
  processors that are connected directly (`findings.ts`, `examples.ts`, `llm.md`).
- 2026-12-14 — A plan may contain steps that only become possible through earlier steps, such
  as stop and start. They are checked when it is their turn, and the approval says so.
- 2026-12-14 — Arrows drawn by the MCP server get bends like in NiFi's own page: a loop for a
  component connected to itself, a detour beside an arrow that is already there.
- 2026-12-14 — Added to the file map: `test/support/**` (fake NiFi and fixtures) and
  `web/test/**` (pure logic of the page). The pages are called “Changes” and “Connect AI”.
- 2026-12-14 — Goal 3 left this repository (ADR-0003). `src/changes`, `src/mcp`, the pages “Changes”
  and “Connect AI” and their tests are now in Apache-Nifi-MCP, which uses this project as a git
  submodule. In return `src/index.ts` offers what it needs, and `web/src` has the parts both pages share.
- 2026-12-15 — Answers from NiFi are converted field by field (`src/nifi/normalize-values.ts`). An odd
  or missing field costs that field, not the component or the whole analysis, and components that
  NiFi lists twice are stored once. `test/analysis/garbled-answers.test.ts` damages answers at random.
