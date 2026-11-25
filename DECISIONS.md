# DECISIONS

This is an append-only log of choices the spec did not make. Each entry gives the date, the decision, and why. Assumptions are recorded here too.

## 2026-11-25: Regulatory position (owner's decision)

- Launch is unlicensed for gambling, unregistered with the FCA, crypto-only (SOL), with no KYC and no geo-block. Players warrant that real-money play is legal where they live.
- **Assumption:** the product sits outside UK gambling licensing only while chance stays minor and incidental. Every random element is isolated in `packages/shared/src/chance.ts` and listed in `docs/CHANCE.md`.
- **Assumption:** holding customer SOL in site-controlled addresses is the kind of activity the FCA expects to be registered (custodian wallet provider under the MLRs). The owner accepts this risk.
- **Copy rule:** never write "regulated", "licensed" or "registered" in UI copy or meta descriptions. Use skill framing ("skill-based, player versus player, no random draw").

## 2026-11-25: Phase numbering

The spec's acceptance criteria are numbered off by one from its phase list. The phase 1 criterion ("two clients see each other with under 100ms perceived divergence") needs movement, and movement is phase 2. So phases 1 and 2 landed together on branch `phase-1-2-core`, and that criterion is their joint gate.

## 2026-11-25: Stack

- **Server and transport:**
  - Fastify 5 with `@fastify/websocket` (`ws`).
  - The transport sits behind `Connection` (`apps/server/src/net/sessions.ts`), so uWebSockets.js can replace it if the 1,000-bot test misses p99 < 50ms.
- **Rendering:** Canvas2D. PixiJS waits until rendering is shown to be the bottleneck.
- **TypeScript:** pinned to 6.0.x. typescript-eslint 8 does not support TS 7 (the native compiler) yet.
- **Wire format:**
  - Hot-path messages (input, snapshot) are binary.
  - Rare control messages are JSON text frames.
  - Snapshots resend all visible pellets every tick (about 100 KB/s per client). Delta-encoding pellets is a phase 5 optimisation if the load test needs it.
- **Server build:** tsup bundles `@arena/shared` (which ships TS source) into `dist/index.js`.

## 2026-11-25: Gameplay interpretations

- **Head-on "larger" means larger mass** (length is derived from mass). An equal-mass head-on is decided by a draw from the `headOnTie` stream, and the seed is logged.
- **Head-on detection:** heads overlap (distance < rA + rB). Any other contact between a head and another snake's body kills the head's owner. A head-to-body hit uses 40% of the attacker's head radius plus the body radius, which is a little forgiving.
- **Kill credit goes to the body owner.** Credit changes no value; gold only moves when someone collects the spilled orbs.
- **Protected snakes are fully intangible:** they cannot kill, be killed, or hit the wall. They can still eat pellets and collect gold.
- **Orbs and the wall:** when the wall contracts, orbs outside it are pulled just inside. Without this, contraction would quietly turn players' gold into house expiry, which conflicts with the trust positioning.
- **Boost:** burns 2 mass every 2 boosted ticks, dropped as a pellet at the tail. Boosting is not allowed at mass ≤ 80. It never touches value.
- **Size cap:** maxMass = 400 + 4 × carried cents.
- **Input queue:** the server applies at most one input per tick, from a queue of at most 8. Extra inputs are dropped and counted, so sending faster cannot buy speed. A seq at or below the last acked or queued seq is rejected and counted.
- **Empty queue:** the server repeats the last intent. This causes the one-tick (11px, about 50ms) worst-case divergence seen under jitter.
- **Disconnect:** the snake holds its current heading with boost off for 30s, then dies normally: its value spills as gold. Reconnecting with the session token within that window reclaims the snake.

## 2026-11-25: Sessions before accounts

Phases 1–3 have no accounts. The account key is a random 24-byte token issued by the server, kept in `sessionStorage` (one per browser tab). A token the server does not know is never adopted: a new one is issued instead. "One session per account" is enforced on this key, and phase 4 swaps it for the authenticated account id.

## 2026-11-25: Rounding (money)

- All money is an integer: USD in cents (`bigint`), SOL in lamports (`bigint`).
- `packages/shared/src/money.ts` is the only place money is divided. Every division is floor division:
  - fees are floored, so rounding favours the player
  - payouts and conversions are floored, so the house never pays a fraction it does not hold
  - any sub-minimum remainder goes to the house
- A death spill uses `splitExact`, which always sums exactly to the carried value.
- Lint blocks float literals, `parseFloat` and the `number` type in money modules.

## 2026-11-25: Currency

USD throughout:

- lobbies $1, $5 and $100
- rake caps of $2 (the $1 and $5 tiers) and $5 (the $100 tier), replacing the spec's £2 and £5
- minimum cashout $0.50

## 2026-11-25: Rate limiting

WS connects are rate-limited per IP by an in-memory token bucket (`MemoryTokenBucket`). The Redis-backed version, needed so limits hold across processes, arrives with Redis in phase 4 behind the same `RateLimiter` interface. HTTP uses `@fastify/rate-limit`. Each socket is capped at 60 messages per second; going over closes it with a protocol violation.

## 2026-11-25: Replay storage

Replays are NDJSON files in `REPLAY_DIR`, one per arena per UTC hour, deleted after 30 days. Each file records the arena master seed, every derived chance seed, every applied input per tick, spawns, deaths, refunds and orb expiries. They move to durable storage when Postgres lands.

## 2026-11-25: OPEN (money path, needs owner decision before phase 5): carried gold on a server fault

- The spec says a server fault mid-game "refunds the stake". A snake can carry more than its stake (gold collected from others) or less (it has not lost anything yet, but it might).
- **Options:**
  - (a) refund only the stake, so gold above the stake goes to the house
  - (b) settle the full carried value with no fee, like a free cashout
  - (c) refund the stake and settle gold above it with no fee, which is the same as (b)
- **Recommendation:** (b), as most consistent with the trust positioning.
- **Current behaviour (play value only):** shutdown records the whole carried value as ended-by-fault in `audit().refunded`.

## 2026-11-25: Phase 3 wall and spawn parameters

- **Wall target:** `1400 + 450·sqrt(alive)`, clamped to the range 1400–12000.
  - Growth is linear over 2 s and contraction is linear over 4 s (80 ticks).
  - The rate is fixed when the target changes, so each contraction takes its full 4 s from the event that triggers it.
- **Charge lane:** 2 s of boosted travel (880px) ahead of each head, 150px either side. A candidate inside a lane keeps 25% of its score.
- **Heading search:** 24 evenly spaced headings with a random offset. The cast is 1.5–2 s of normal-speed travel.
  - A heading is rejected if:
    - the cast endpoint is within 120px of the wall
    - any body point within the cast distance is within 30° of the heading
    - a larger snake's head lies within 60° ahead, inside the closing distance, and is moving toward us
  - Among valid headings, open space ahead wins, with a bias toward the centre that is 4× stronger when the wall radius is below 2240px ("tight").
- **Last death:** "never reuse the last death position" means no spawn within 300px of the player's own last death head position.

## 2026-11-25: Snapshot cost (early warning for the phase 5 load test)

- **Before tuning:** 200 bots with snapshots of every pellet in an 1800px box every tick gave an 80–115 ms tick. About 80% of the time went on building snapshots.
- **Changes:**
  - the interest box is now 1400px
  - pellets, which never move, are resent only every 3rd tick (about 7 Hz)
  - orbs, which carry value, and snakes are still sent every tick
  - the item grid now uses dense arrays with swap-remove
  - client zoom-out is capped at 0.7 to match the smaller interest box
- **Results after the changes:**
  - In-process benchmark (`tools/bench-arena.ts`):
    - 200 players: p50 12 ms, p99 47 ms
    - 1,000 players: p50 110 ms, so it fails
  - Networked, with 200 bots on the same machine: 60–90 ms server tick, so it fails.
- **Phase 5 work needed to reach 1,000 bots at p99 < 50 ms:**
  - delta or quantised encoding of remote snake bodies, which is most of the bytes at density
  - spawn clearance queries through the body grid instead of scanning every body
  - per-snapshot buffer reuse
  - running the bots on a separate machine from the server
