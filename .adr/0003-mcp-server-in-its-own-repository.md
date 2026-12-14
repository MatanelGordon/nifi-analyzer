# The MCP server lives in its own repository and uses this one

This project stays an analyzer that only reads. The MCP server, with everything that
can change a NiFi, lives in [Apache-Nifi-MCP](https://github.com/MatanelGordon/Apache-Nifi-MCP).
It includes this repository as a git submodule and uses it as a library, through
`src/index.ts`.

**Status:** accepted

## Considered options

- *Keep both in one program* — rejected: people who only want to analyze would run a
  server that can also stop their flow, and every change to one side would risk the other.
- *Copy the NiFi client into the MCP server* — rejected: the differences between NiFi
  versions and clusters are the hard part, and two copies would drift apart.

## Consequences

- Nothing in this repository may start, stop, create or connect anything in NiFi.
- `src/index.ts` is a contract. Before changing something it exports, look at how the
  MCP server uses it.
- The MCP server sees a change here only after its submodule is moved to the new commit.
