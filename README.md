# Snake Arena

A server-authoritative multiplayer snake arena: skill-based, player versus player.

## Layout

| Path              | What                                                                                                                                                           |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared` | Constants, wire protocol, deterministic movement (`stepSnake`), seeded chance (`chance.ts`) and money primitives (`money.ts`). Used by both client and server. |
| `apps/server`     | A long-lived Fastify + WebSocket server running the 20 Hz authoritative tick loop.                                                                             |
| `apps/client`     | Vite + Canvas2D browser client with prediction, reconciliation and interpolation. Never imports server code.                                                   |
| `tools`           | Headless clients for acceptance and load checks.                                                                                                               |
| `DECISIONS.md`    | Every choice the spec left open, and the assumptions made.                                                                                                     |
| `docs/CHANCE.md`  | Every random element in the game.                                                                                                                              |

## Develop

```powershell
pnpm install
pnpm dev
```

`pnpm dev` starts the server on `:8080` and the client on `:5173`. Open two browser windows at http://localhost:5173 to play against yourself.

Add `?lag=50` to the URL to simulate 50 ms of latency each way.

## Check

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm acceptance:divergence
```

`pnpm acceptance:divergence` boots a server and runs two headless clients with 50 ms lag and 40 ms jitter. It fails unless p95 perceived divergence is under 100 ms.

To run headless bots against a server that is already running:

```powershell
pnpm bots --clients 200 --seconds 120
```

## Load test (spec phase 6 gate)

The gate is 1,000 bots for 10 minutes with p99 server tick under 50 ms and no dropped sessions. Run it on Linux, as in production. Windows charges about 6× more per socket write and can't pass it.

First, on an Ubuntu box with Node 22+ and at least 8 cores, install pnpm and the dependencies:

```bash
corepack enable && pnpm install
```

Then run the test:

```bash
pnpm bot-army --bots 1000 --minutes 10 --workers 4
```

The run starts its own server (play-value arena, uWebSockets.js game socket on port 18091) and four bot worker processes. It prints the server's tick percentiles every 10 seconds and ends with PASS or FAIL.

For profiling, `pnpm exec tsx tools/bench-arena.ts --players 1000 --ticks 1200 --trace 1` measures pure simulation and snapshot cost with no network.

## Configuration

All configuration is environment variables; see `.env.example`. Features that have not launched are behind `FLAG_*` variables, and all of them default to off.

## Status

- **Built:**
  - phases 1 and 2: tick loop, movement, food, collision, growth, gold, disconnect grace, one session per account, graceful shutdown
  - phase 3: player-count wall, the full spawn algorithm, spawn protection
  - phase 4: accounts (18+ and versioned Terms acceptance), double-entry ledger, per-account devnet deposit addresses, webhook deposits credited at finalized, sweeps, hot/cold cap, reserves, alerts
  - phase 5: paid $1 arena, the 3 s cashout countdown with cancel and cooldown, 10% rake with caps, partial cashout (flag off), fee-free refunds on server faults (graceful or crash), withdrawals through the outbox, public payout feed
  - phase 6 (gate pending a Linux run): protocol v2 delta snapshots, uWebSockets.js game socket, `pnpm bot-army`
  - phase 7: practice arena with bots (flag off by default), minimap with crown, touch controls, cosmetics shop
- **Next (spec phase 8):** mainnet, $1 tier only.

## Money side (local)

```powershell
pnpm dev:db
```

`pnpm dev:db` starts an embedded Postgres 17 on port 55432; leave it running. `docker compose up -d` also works.

Copy `.env.example` to `apps/server/.env` and fill in the secrets. Then run `pnpm dev` as usual.

To check deposits end to end on devnet:

```powershell
pnpm devnet:deposit --count 3
```

This needs a funded devnet payer, so the first run prints an address to fund at faucet.solana.com.
