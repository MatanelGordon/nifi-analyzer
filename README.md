# NiFi Analyzer

Find out why an Apache NiFi flow is slow or failing. Works with NiFi 1.x and 2.x, on one server or a cluster, and needs no internet access.

![The flow on a canvas like NiFi's, with the findings of the latest analysis](docs/images/flow.png)

- **See the flow** the way NiFi draws it, with live counters, and with the problems marked on the canvas.
- **Analyze it.** One click reads the flow, its history and its provenance events, and names the problems: which processor holds up a chain of full queues, what is overloaded, what is invalid, what fails.
- **Query it.** Every analysis is a SQLite database. Query it in the browser, or download it for DB Browser, DataGrip or Superset.
- **Let an AI client operate it.** A built-in MCP server lets Claude and other clients read the flow in plain words and ask to change it. Nothing in NiFi changes until a person approves.

## Start

### With Docker

```bash
docker compose up -d
```

Open <http://localhost:3000>, and sign in with the address, username and password you use for NiFi itself.

When NiFi runs on the same computer, its address is `https://host.docker.internal:8443`, not `localhost`. Inside a container, `localhost` is the container.

### On a network without internet

Build the image once on a computer that is online, and carry the file over.

```bash
scripts/export-image.sh                 # for Intel and AMD servers
scripts/export-image.sh linux/arm64     # for ARM servers
```

Then, on the other side, with the file and `docker-compose.yml` next to each other:

```bash
docker load -i nifi-analyzer-2.0.0-amd64.tar.gz
docker compose up -d --no-build
```

Fonts, scripts and the SQLite engine are inside the image. The app talks to your NiFi and to nothing else.

### With Node.js

Needs Node.js 22.12 or newer, and pnpm 10.

```bash
pnpm install
pnpm build
pnpm start
```

## Connect an AI client

1. Open **Connect AI** in the app and create a key.
2. Copy the settings for your client. For Claude Code it is one command:

   ```bash
   claude mcp add --transport http nifi http://localhost:3000/mcp --header "Authorization: Bearer YOUR_KEY"
   ```

3. Ask something: “Why is my flow slow?”

For a client that can only start programs, use `docker exec -i -e NIFI_MCP_TOKEN=YOUR_KEY nifi-analyzer nifi-mcp`.

| It can do this on its own | It has to ask first |
|---|---|
| Find components by name, read their settings, state and errors | Start, stop, enable and disable processors, ports, process groups and controller services |
| Read queues, throughput, history and messages | Create process groups and ports |
| Follow a FlowFile through the flow | Import a flow from a NiFi Registry bucket |
| Run an analysis and query it | Draw connections between processors, ports, funnels and process groups |
| List buckets, flows and versions | Several of these as one plan, approved once |

**How approval works.** The client shows you the change and asks, if it supports that (MCP elicitation). Otherwise the request waits on the **Changes** page of the app, for 15 minutes. If something changed in NiFi in the meantime, the step fails instead of overwriting it. Set `MCP_APPROVAL=web` to always approve in the app, or `MCP_READ_ONLY=true` to switch changes off.

It cannot delete components, empty queues or edit properties. Every key acts as the NiFi user who created it, so NiFi's own permissions apply. Every request and decision is written to the server's log.

## Settings

All are environment variables, and all are optional.

| Variable | Default | Meaning |
|---|---|---|
| `PORT`, `HOST` | `3000`, `0.0.0.0` | Where the app listens |
| `NIFI_URL` | | Filled in on the sign-in page |
| `NIFI_VERIFY_TLS` | `false` | Check NiFi's certificate |
| `NIFI_CA_FILE` | | Certificate file of your own authority. Switches the check on |
| `DATA_DIR` | `./data`, in Docker `/data` | Where analyses are kept |
| `ANALYSIS_TTL_HOURS` | `24` | Analyses are deleted this long after they finish |
| `MAX_PARALLEL_ANALYSES` | `2` | More wait their turn |
| `MCP_APPROVAL` | `auto` | `web` approves changes only in the app |
| `MCP_READ_ONLY` | `false` | AI clients cannot ask for changes |
| `MCP_TOKEN` | | A fixed key, at least 16 characters, that survives restarts. It acts as `NIFI_USERNAME` with `NIFI_PASSWORD` at `NIFI_URL`. To approve its changes in the app, sign in as that same user |
| `PASSWORD` | | Allows replacing `llm.md` with `POST /update-llm?password=…`. Off without it |

The app itself speaks plain HTTP. If others reach it over a network, put it behind a proxy with HTTPS, because people type their NiFi password into it.

Passwords and keys are only kept in memory. After a restart, people sign in again and create a new key.

## From the command line

```bash
NIFI_USERNAME=admin NIFI_PASSWORD=secret pnpm analyze --nifi-url https://localhost:8443
```

This writes `data/output.db` and prints the findings. `pnpm analyze --help` lists the options: `--pg-id`, `--provenance`, `--hours` and `--out`.

## The database

[llm.md](llm.md) describes every table and column, and has queries to start from. Paste it into any AI chat, and ask your question in plain words. The **Query** page has a button that copies it.

Tables from version 1 keep their names and columns. One thing is different: `provenance_events.id` used to be NiFi's own event number, which is not unique in a cluster. It is now a number of its own, and NiFi's is in `nifi_event_id`.

## When something does not work

| You see | Reason |
|---|---|
| “refused the connection” | Wrong port, or `localhost` from inside Docker. See [Start](#start) |
| “refuses requests addressed to” | NiFi only answers to names it knows. Use the name you use in the browser, or add this one to `nifi.web.proxy.host` in `nifi.properties` |
| “did not accept this username and password” | Use the login of NiFi's own sign-in page. Certificates and single sign-on are not supported |
| “may not read provenance” | Your NiFi user needs the policies *query provenance* and *view provenance*. The rest of the analysis still completes |
| Parts under “Could not be read” | NiFi refused or failed on those components. Everything else is complete |

## Development

```bash
pnpm dev             # server on 3000, web page with live reload on 5173
pnpm test            # unit and integration tests, with a simulated NiFi
pnpm test:coverage
pnpm typecheck
```

To try things against a real NiFi on your computer (Docker, about 2 GB of memory):

```bash
nifi/scripts/start-nifi.sh v1     # NiFi 1.28 on https://localhost:8080, or v2 for NiFi 2.2
nifi/scripts/stop-nifi.sh v1
```

On Windows, use the `.bat` files next to them. NiFi needs a minute or two before it answers.

The end-to-end tests use their own containers: NiFi 1.28, NiFi 2.2, a two-node cluster and a registry.

```bash
docker compose -f test/e2e/docker-compose.yml --profile '*' up -d
pnpm test:e2e
docker compose -f test/e2e/docker-compose.yml --profile '*' down -v
```

| Folder | What is in it |
|---|---|
| `src/nifi` | Everything that talks to NiFi. `mutations.ts` is the only file that can change it |
| `src/analysis` | Reads a flow into SQLite, looks for problems, runs queries |
| `src/changes` | Plans changes, waits for approval, carries them out |
| `src/mcp` | Tools for AI clients |
| `src/server` | Web server, sign-in and JSON API |
| `web` | The web page (React) |
| `.adr` | Decisions, and why they were made |

## License

ISC
