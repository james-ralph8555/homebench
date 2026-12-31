# Multi‑Tab Architecture

Single‑leader multi‑tab coordination for DuckDB‑WASM. The leader tab owns the DuckDB database and OPFS persistence. Client tabs proxy queries to the leader and receive streamed results.

## Roles

- Leader: Holds a Web Locks lock, initializes DuckDB, opens OPFS DB, executes queries, streams results, serializes writes, and sends heartbeats.
- Client: Proxies read/write queries to the leader, handles streaming responses, and waits in the lock queue to take over when the leader goes away.

## Transport

- Control plane: `BroadcastChannel` (`homebench:duckdb`) for heartbeats (`hb`), connection (`connect`/`connect_ack`), query responses, leader changes (`leader_changed`), and Take Control handoff (`handoff_request`/`handoff_ready`).
- Data plane: Queries are currently sent via `BroadcastChannel` from `boot.ts` (a simulated `MessagePort`). `leader.ts` handles both the simulated broadcast path (`handleBroadcastQuery`) and a real `MessagePort` pathway for future use.
- Arrow fallback: If Arrow IPC serialization fails on the leader, it automatically falls back to JSON rows for that request.
- Changed data: Not part of this protocol. The tab that wrote announces it on the channel `homebench:data` (`lib/dataChanges.ts`).

## Query Streaming

- Formats: Arrow IPC (preferred) or JSON batches.
- Chunking: Arrow buffers chunked up to `maxChunkSize` (2MB default). JSON paginated with `LIMIT/OFFSET` (`defaultChunkRows` = 20k).
- Writes: Serialized via `writeMutex` on the leader. UI writes should use `durableOperations.executeDurableWrite` which performs connection health checks, attempts recovery for write‑mode corruption, `CHECKPOINT`s after writes, and retries transient lock errors.
- Scripts: A `script` request runs its statements on one leader connection, so temp tables and transactions carry over. The leader answers with one Arrow IPC payload per statement (`StatementPayload`) as each finishes.
- Files: `register_file` hands a `File` picked in a client tab to the leader, which registers it with DuckDB. `read_file` gets a file that a query wrote, such as `COPY ... TO`, as a `Blob`. `drop_file` releases either. Browsers pass on references to files, not their contents.
- Cancellation: `cancel` interrupts a running script on the leader, or takes it out of the queue for writes, also over the broadcast transport. The client waits for the leader's answer, which reports what still finished. Single queries sent over it run to completion.

```mermaid
sequenceDiagram
  participant CT as Client Tab
  participant C as Multi‑Tab Client
  participant BC as BroadcastChannel
  participant L as Leader Tab
  participant LD as DuckDB (Leader)

  CT->>C: queryStream(sql, args, fmt)
  C->>BC: SqlRequest (stream)
  L->>LD: execute (serialize writes)
  alt Arrow
    LD-->>L: Arrow Table
    L-->>BC: Arrow IPC chunks
    BC-->>C: chunk
  else JSON
    LD-->>L: rows
    L-->>BC: JSON batches
    BC-->>C: rows
  end
  C-->>CT: stream to UI
```

## Leader Election & Failover

- Election: Web Locks API (`homebench:duckdb`). A booting tab requests the lock with `ifAvailable`; if it gets it, it leads for as long as the tab lives. If Web Locks is unavailable, the tab assumes leadership (fallback).
- Failover: Every client keeps a queued request for the same lock. When the leader tab closes, crashes, or reloads, the browser grants the lock to exactly one waiting client, which opens the OPFS database and starts serving queries. Queries that reach it while the database is still opening wait for it.
- Pages that were left: Chromium keeps a page in memory after someone leaves it, with its lock but without running it. It is dropped when another tab asks for the lock or sends it a message. A tab that starts then stops waiting for an answer to its `connect` as soon as it gets the lock. A tab that has been open sends a `connect` before every request, and every 2s for the status bar (`ensureLeader`). That makes the browser drop the page, and the request goes to whoever leads next, which can be the same tab.
- In‑flight queries: A new leader broadcasts `leader_changed`; clients reject queries that were sent to the previous leader with `LeaderCrashError` instead of waiting forever. A client that is still waiting for its connection asks for it again, because nobody answers a `connect` that arrives while the lock changes hands.
- Take Control (`Run queries here` in the status bar): The requesting client posts `handoff_request`. The leader stops running scripts (`DatabaseHandedOverError`), waits up to 5s for other writes, checkpoints and closes its database, then answers `handoff_ready`; the requester steals the lock (`steal: true`) and opens the database. The old leader rejoins as a client, whose requests wait up to 5s for the new leader. If the requester never takes over, the leader reopens its database after 10s.
- Heartbeats: Leader posts `hb` every 1.5s; clients record `lastHeartbeat` for status display only. Liveness is decided by the lock, not by heartbeats.

## Message Types

- SqlRequest, by `type`:
  - `sql`: `{ id, sql, args?, mode: 'ro'|'rw', fmt?: 'arrow'|'json', chunkRows? }`
  - `script`: `{ id, statements, mode: 'ro'|'rw' }`
  - `register_file`: `{ id, name, file }`
  - `read_file`: `{ id, name }`
  - `drop_file`: `{ id, name }`
  - `cancel`: `{ id }`
- SqlResponse: `{ id, ok: boolean, chunk? (Arrow), rows? (JSON), statement?, file?, done?, error? }`
- Control: `hb`, `connect`, `connect_ack`, `query`, `query_response`, `leader_changed`, `handoff_request { from }`, `handoff_ready { to }`

## Public Entry Points

- Boot/state/cleanup
  - `boot({ onBecomeLeader, onStepDown }, customConfig?)`: Start election + channel; resolves when the role is decided (for the leader, once its database is open). The hooks open/close the database whenever this tab's role changes.
  - `requestLeadership()`: Take Control; resolves once this tab leads.
  - `ensureLeader()`: Resolves once a tab leads that can answer, or after 5s. `DuckDBManager.getDatabaseState()` calls it, so requests that start there need not.
  - `getMultiTabState()`: `{ isInitialized, isLeader, lastHeartbeat, ... }`.
  - `cleanup()`: Stop timers, cancel the queued lock request, and close the channel. A held leadership lock stays held until the page unloads.

- Client (`client.ts`)
  - `initializeClient(requestLeaderConnection)`: Sets up connection using provided requestor.
  - `executeQuery(sql, args?, mode?)`: Returns Arrow table (auto JSON→Arrow fallback).
  - `executeQueryJson(sql, args?, mode?)`: Returns JSON rows.
  - `queryStream({ sql, args?, fmt?, chunkRows?, onArrowChunk?, onJsonChunk? })`.
  - `executeScript(statements, { mode, signal, onResult })`: Aborting `signal` cancels on the leader.
  - `registerFile(name, file)` / `readFile(name)` / `dropFile(name)`.
  - `cancelQuery(id)` / `cancelAllQueries()` / `failInflightQueries(error)`.
  - `getClientState()` / `forceReconnect()`.

- Leader (`leader.ts`)
  - `setLeaderDatabase(db | null, isOpfsSupported)`: Set (or clear, when stepping down) the database queries run against.
  - `handleBroadcastQuery(queryData, channel)`: BroadcastChannel query handling.
  - `handleClientConnection(port)`: Real `MessagePort` path (future).
  - `getLeaderStats()`.

- Manager (`duckdbManager.ts`)
  - `DuckDBManager` boots multi‑tab (`boot()`), opens the DB whenever this tab becomes leader and closes it when it steps down, exposes unified query and streaming APIs, `requestLeadership()`, and reports status with `getMultiTabStatus()`.

## Integration Guidance

- Use `durableOperations` from UI: `executeReadQuery`, `executeScript`, `executeStreamingReadQuery`, `executeDurableWrite`.
- Components should not hold raw DB connections; the leader manages connections, clients proxy via the transport.

## Configuration

- Defaults (`types.ts`):
  - `lockName: 'homebench:duckdb'`
  - `channelName: 'homebench:duckdb'`
  - `heartbeatInterval: 1500ms`
  - `maxChunkSize: 2MB` (Arrow), `defaultChunkRows: 20000` (JSON)
- Override with `boot(hooks, { ...overrides })` at app start.

## Non‑Functional Behavior

- Privacy: All coordination and data remain in‑browser; no network usage.
- Durability: Writes checkpointed and flushed; periodic background flush on visibility changes and interval.
- Concurrency: Reads concurrent; writes serialized per leader process.
