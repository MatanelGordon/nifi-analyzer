# Changes to NiFi need a human approval that the AI client cannot give itself

The MCP server can change a production NiFi (start, stop, enable, disable, create
groups and ports, import from a registry bucket, connect components). Every change
is first turned into a *change request* that describes its effect in plain words,
and nothing is sent to NiFi until a person approves it. Approval comes from the MCP
client's own prompt (elicitation) when it has one, and otherwise from the web UI.

**Status:** moved to the NiFi MCP server, see [ADR-0003](0003-mcp-server-in-its-own-repository.md)

## Considered options

- *A `confirm: true` tool argument or a "call again with this token" step* —
  rejected: the model can supply both, so it is a convention and not a permission.
- *Relying on the MCP client's tool-permission dialog* — rejected: clients let
  people auto-approve tools, and it shows raw JSON instead of the effect.

## Constraints this creates

- No MCP tool may call a NiFi mutation directly. All of them go through
  `src/changes/`.
- A request may be approved only by someone signed in to the same NiFi with the
  same username as the connection that will run it. Otherwise a read-only user
  could approve work that runs with someone else's rights.
- Tool results must never contain anything that would let the model approve a
  request.
- There are no delete or empty-queue operations.
