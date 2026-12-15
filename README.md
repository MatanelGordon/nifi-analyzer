# NiFi Analyzer

Find out why an Apache NiFi flow is slow or failing. Works with NiFi 1.x and 2.x, on one server or a cluster, and needs no internet access.

![The flow on a canvas like NiFi's, with the findings of the latest analysis](docs/images/flow.png)

- **See the flow** the way NiFi draws it, with live counters, and with the problems marked on the canvas.
- **Analyze it.** One click reads the flow, its history and its provenance events, and names the problems: which processor holds up a chain of full queues, what is overloaded, what is invalid, what fails.
- **Query it.** Every analysis is a SQLite database. Query it in the browser, or download it for DB Browser, DataGrip or Superset.

It only reads. To let an AI client such as Claude explore a flow and change it with your approval, use the [NiFi MCP server](https://github.com/MatanelGordon/Apache-Nifi-MCP), which is built on this project.

## Start

### With Docker

```bash
docker compose up -d
```

Open <http://localhost:3000>, and sign in with the address, username and password you use for NiFi itself.

When NiFi runs on the same computer, its address is `https://localhost:8443`, as in the browser. Docker Compose takes care that `localhost` is your computer and not the container.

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

## Settings

All are environment variables, and all are optional. With Docker Compose, put them into a file called `.env` next to `docker-compose.yml`.

| Variable | Default | Meaning |
|---|---|---|
| `NIFI_ANALYZER_PORT` | `3000` | With Docker Compose: the port on your computer |
| `PORT`, `HOST` | `3000`, `0.0.0.0` | Without Docker: where the app listens |
| `NIFI_URL` | | Filled in on the sign-in page |
| `NIFI_VERIFY_TLS` | `false` | Check NiFi's certificate |
| `NIFI_CA_FILE` | | Certificate file of your own authority. Switches the check on. With Docker Compose, also remove the `#` in front of `./certs:/certs:ro`, put the file into the folder `certs`, and use `/certs/your-file.pem` |
| `LOCALHOST_ADDRESS` | `host.docker.internal` with Docker Compose | Where `localhost` in the address of NiFi leads |
| `DATA_DIR` | `./data` | Without Docker: where analyses are kept |
| `ANALYSIS_TTL_HOURS` | `24` | Analyses are deleted this long after they finish |
| `MAX_PARALLEL_ANALYSES` | `2` | More wait their turn. One person can have 3 waiting or running |
| `TRUST_PROXY` | `false` | Set to `true` behind a proxy, so that the app believes its `X-Forwarded-For` and `X-Forwarded-Proto` |
| `PASSWORD` | | Allows replacing `llm.md` with `POST /update-llm?password=…`. Off without it |

The app itself speaks plain HTTP. If others reach it over a network, put it behind a proxy with HTTPS and set `TRUST_PROXY=true`, because people type their NiFi password into it.

Passwords are only kept in memory. After a restart, people sign in again, and earlier analyses are gone. Download the ones you want to keep. Each person has their latest 20.

An analysis stores at most 500,000 provenance events. Use a smaller process group or fewer events per processor to see more of one part. The app connects to NiFi directly and ignores `HTTP_PROXY` and `HTTPS_PROXY`.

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
| “refused the connection” | Wrong port. Or the container was started without Docker Compose, where `localhost` is the container itself: set `LOCALHOST_ADDRESS` |
| “refuses requests addressed to” | NiFi only answers to names it knows. Use the name you use in the browser, or add this one to `nifi.web.proxy.host` in `nifi.properties` |
| “sends visitors on to” | NiFi is at another address. Enter that one instead |
| “did not accept this username and password” | Use the login of NiFi's own sign-in page. Certificates and single sign-on are not supported |
| “may not read provenance” | Your NiFi user needs the policies *query provenance* and *view provenance*. The rest of the analysis still completes |
| Parts under “Could not be read” | NiFi refused or failed on those components. Everything else is complete |

## Development

```bash
pnpm dev             # server on 3000, web page with live reload on 5173
pnpm test            # unit and integration tests, with a simulated NiFi
pnpm test:coverage
pnpm test:browser    # drives the page in a real Chrome or Edge
pnpm typecheck
pnpm build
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
| `src/nifi` | Everything that talks to NiFi |
| `src/analysis` | Reads a flow into SQLite, looks for problems, runs queries |
| `src/server` | Web server, sign-in and JSON API |
| `src/index.ts` | What other projects can use, such as the NiFi MCP server |
| `web` | The web page (React) |
| `.adr` | Decisions, and why they were made |

## License

ISC
