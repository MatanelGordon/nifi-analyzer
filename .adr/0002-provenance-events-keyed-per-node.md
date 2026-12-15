# Provenance events get our own key, unique per cluster node

Each NiFi node numbers its provenance events separately, and a cluster returns the
`id` as `<nodeId><eventId>`. Using that value as an `INTEGER PRIMARY KEY` turned it
into `NaN`/`NULL` and broke the attributes table with a constraint error; a later
fix hid the error by skipping every event from a cluster. `provenance_events.id` is
now a key we generate, and `UNIQUE (node_id, nifi_event_id)` identifies the event.

**Status:** accepted

## Consequences

- Joins on `provenance_events.id` keep working. Code that treated `id` as the NiFi
  event number must use `nifi_event_id`.
- `id` does not follow event order. Sort by `event_time`.
