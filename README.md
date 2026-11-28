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

## Set up on another computer

The latest work is on the `parity` branch, which is the repository's default for now. `main` holds phases 1–3 only, until the money code has been reviewed and merged.

1. Install Node 24 or newer and Git, then turn on pnpm:

   ```powershell
   corepack enable
   ```

2. Clone and install:

   ```powershell
   git clone https://github.com/bodh1surf/crypto-slither.git
   ```

   ```powershell
   cd crypto-slither; pnpm install
   ```

3. Game only (no money): run `pnpm dev`.
4. Money side: start the database with `pnpm dev:db`, then give the server an `apps/server/.env` in one of two ways:
   - **Fresh:** copy `.env.example` to `apps/server/.env` and fill in the secrets. The new computer gets new devnet deposit addresses and an empty database.
   - **Same state as the old computer:** copy `apps/server/.env` and the whole `data/` folder across privately, by USB stick or your own cloud drive. **Never commit them.** They hold the keystore passphrase, the devnet keystore and payer wallet keys, and the local database.

Neither `.env` nor `data/` is in Git; `.gitignore` excludes both on purpose.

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
  - phase 3: player-count wall and the full spawn algorithm (spawn protection later removed for parity)
  - phase 4: accounts (18+ and versioned Terms acceptance), double-entry ledger, per-account devnet deposit addresses, webhook deposits credited at finalized, sweeps, hot/cold cap, reserves, alerts
  - phase 5: paid arena, hold Q (or the button) for 3 s to cash out, 10% rake with caps, fee-free refunds on server faults (graceful or crash), withdrawals through the outbox, public payout feed
  - phase 6 (gate pending a Linux run): protocol v2 delta snapshots, uWebSockets.js game socket, `pnpm bot-army`
  - phase 7: practice arena with bots (on by default), minimap with crown, touch controls, cosmetics shop
  - since: owner payouts, leaderboard and levels, $1 / $10 / $100 tiers ($10 and $100 behind flags), Google sign-in, settings menu, spectate after death
- **Waiting on:** the real devnet deposit test (needs a funded payer), the Linux load test, and a human review of the money code.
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
