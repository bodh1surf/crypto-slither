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

## 2026-11-25: Phase 4 (accounts, ledger, devnet deposits)

- **Acceptance numbering:** the spec's "Phase 4 acceptance" (10 deposit → play → cashout → withdraw cycles) needs cashout and withdrawals, which are phase 5, for the same off-by-one reason as phase 1. The phase 4 gate here is: devnet deposits credited exactly once at finalized, verified end to end by `pnpm devnet:deposit`. The full 10-cycle gate closes phase 5.
- **Database layer:** plain SQL via `pg`, not kysely. The ledger relies on Postgres features (deferred constraint triggers, append-only triggers, SERIALIZABLE retries) that are clearest as plain SQL. NUMERIC and INT8 are parsed straight to `bigint`.
- **Ledger currencies:**
  - The ledger holds both SOL (lamports) and USD (cents), and every entry balances to zero per currency. The database checks this at commit, so it holds even if application checks are bypassed.
  - A deposit is booked as SOL into custody against `equity:fx:SOL`, and USD owed to the player against `equity:fx:USD`. The house therefore carries the SOL/USD exchange-rate risk on player balances; this is a business risk to watch.
- **Reserves ratio:** SOL across custody, hot and cold, valued at a fresh price, divided by total USD liabilities. It is `null` when nothing is owed or the price is stale.
- **Deposits below the minimum:**
  - The SOL can't be bounced on-chain. It is booked to `equity:unclaimed_deposits:SOL`, not credited, shown to the player as "below minimum, not credited (contact support)", and raises an alert.
  - Refunds are manual for now.
- **Stale price:**
  - On deposit, the credit is queued as `pending_price` and credited automatically once the price is fresh.
  - On cashout and withdrawal (phase 5), the action is blocked.
- **Webhook trust:** the webhook payload is only a list of signatures to check. We fetch each transaction ourselves at `finalized` and credit only the balance changes we observe there.
  - Unfinalized signatures stay in `pending_signatures`, and an alert fires after 1 hour.
  - This is confirmation polling of known signatures, not chain scanning. Detection is still by webhook, as specified.
- **Keys:**
  - One 32-byte master secret, encrypted at rest (scrypt + AES-256-GCM), derives every deposit key and the hot key via HMAC-SHA256.
  - The keystore is auto-created only on devnet in development. Anywhere else, a missing keystore stops the server from booting.
  - KMS replaces the file behind the same `KeyStore` interface.
  - Anyone holding the master secret plus the passphrase controls every deposit address and the hot wallet.
- **Outbox:**
  - Signed bytes, signature and last valid block height are stored before broadcast.
  - After a crash, the same bytes are rebroadcast.
  - A new signature is created only when the old one is not found AND the block height is past its last valid height (checked twice).
  - The ledger entry is posted only after finalized confirmation, with idempotency key `chain:<id>`.
- **Custody:**
  - Deposit addresses are swept to hot once they hold 0.02 SOL. The address is emptied and pays the 5,000-lamport fee itself.
  - Hot above 20% of liabilities moves to the configured cold address, bringing hot down to 80% of the cap. With no cold address set, an alert fires instead.
  - The hot wallet's book balance is checked against the chain every pass.
- **Price feed:** Pyth Hermes now returns 401 without an API key. Set `PYTH_API_KEY`; until then development uses `PRICE_SOURCE=fixed`, which config refuses on mainnet.
- **Devnet faucet:** the devnet RPC faucet is closed (HTTP 410). The test payer must be funded once at faucet.solana.com, which requires a person.
- **Docker:** Docker Desktop would not start on the dev machine. Local Postgres comes from `embedded-postgres` instead (`pnpm dev:db`; tests start their own). CI uses Postgres 17 and Redis 7 service containers. Docker Compose is still provided.
- **Sessions:**
  - httpOnly, SameSite=Lax cookies holding a 32-byte token; only its sha256 is stored.
  - State-changing requests must come from an allowed origin once `CORS_ORIGINS` is set (required in production).
  - The Vite dev server proxies `/api` and `/ws`, so development is same-origin.
- **Identity:**
  - A signed-in player's game identity is `acct:<id>` from the session cookie. The guest token is ignored, so "one session per account" holds across devices.
  - Guests can still play the free arena.
- **Rate limits:** Redis-backed (an atomic Lua token bucket) when `REDIS_URL` is set, otherwise in-memory. If Redis is down they fail open and log a warning: they are a safety control, not authorization.
- **Terms:**
  - The Terms are a versioned markdown file. The text is hashed after the company name and address are filled in. Editing a published version without bumping the version number stops the server from booting.
  - v1 is marked DRAFT FOR LEGAL REVIEW.
- **Fee disclosure:** all four places from spec §13 are now present: Terms §5, a collapsed FAQ item near the bottom, the final how-to-play step, and the grey line under the deposit button.

## 2026-11-25: Phase 5 (cashout, rake, withdrawals): owner decisions

- **Server fault:** a fault mid-game credits the player everything the snake carried, with no fee. This resolves the OPEN item above.
- **Minimum cashout:** a cashout below $0.50 gross is blocked. A partial cashout that would leave $0.01–$0.49 on the snake cashes out everything instead. The house only ever absorbs sub-cent rounding, never a live player's remainder.
- **Partial cashout:** built and tested, but behind `FLAG_PARTIAL_CASHOUT` (default off). When on, Shift+Q or Shift-click asks for an amount, the banked part is paid less rake, and the rest stays on the snake with a smaller size cap.

## 2026-11-25: Phase 5 interpretations

- **Stale price:** the user's rule "block cashouts on a stale price" exists to prevent conversion at a stale rate. A cashout moves USD in play to the USD balance with no conversion, so it is never blocked by price. Withdrawals (USD → SOL) are blocked with `price_stale`, and deposits are queued.
- **Who can play:** with a database configured, the $1 arena is paid. Guests can't spawn and get `sign_in_required`, so play value can never mix with real value. Entry also requires the current Terms to be accepted, an active account, and a balance of at least the stake.
- **Ledger flow:**
  - stake: player → `liability:in_play`
  - cashout: in_play → player (net) + `revenue:rake`
  - expired gold: in_play → `revenue:expired_gold`
  - server-fault refund: in_play → player (full carried value)
  - deaths and gold pickups move value within in_play and post nothing
- **Durability:** the tick loop never waits on the database. Every value-out event is appended to `data/journal/usd1.ndjson` and fsync'd before the arena applies it, then posted asynchronously with retries. Every event carries a stable idempotency key, so on boot the journal is replayed and then rotated, and nothing posts twice.
- **Restarts:**
  - Every 5 s the arena writes gold on the ground and live paid snakes to `data/arena-state/usd1.json`.
  - After a graceful shutdown, the gold is restored on boot (it stays in play).
  - After a crash, the snakes in the last snapshot are refunded as a server fault, keyed `crash:<snapshotTime>:<snakeId>` so a refund can't repeat, and the gold is restored.
  - Value that moved between the last snapshot and the crash is caught by the reconciliation alert for human review.
- **Reconciliation:** once a minute, the ledger's in_play must equal the value in the arena plus journaled-but-unposted settlements. Two misses in a row raise `book_game_mismatch`.
- **Settlement code is written twice:** `money/settleA.ts` uses the shared helpers and `money/settleB.ts` is an independent implementation. A property test requires them to agree on 100k random inputs, and checks that payout ≤ carried, net + rake = gross, and gross + remaining = carried. The arena uses A, and B exists only to check it.
- **Cashout display:**
  - The button shows "you receive $X", the net after the fee.
  - The value label on the snake stays gross.
  - The ring is a snapshot flag, so only players within interest range ever receive it.
- **Withdrawal amounts:**
  - The minimum withdrawal is $1.00.
  - The USD amount converts to lamports at a fresh price (floored), and the 5,000-lamport network fee comes out of the amount sent.
  - If the actual fee differs from the estimate, the difference is booked to `expense:network_fees`.
- **Withdrawal requests:**
  - Requests are idempotent on (account, client key). The client creates one key per form, so a double click or a retry pays once.
  - A destination must be a valid, on-curve address that isn't ours.
  - The outbox won't sign a withdrawal the hot wallet can't cover. It alerts `hot_insufficient` and waits for a top-up from cold.
  - A transfer marked failed is reversed in full, automatically.
  - Known gap: a transfer that fails on-chain still costs the hot wallet its fee, and that fee isn't booked yet. The book/chain check flags the difference.
- **Hot→cold rebalancing:** it never moves SOL that queued withdrawals are owed. The cap is 20% of USD liabilities plus pending withdrawal lamports.
- **Reserves:** reserves include pending SOL withdrawals, valued at the same price. A negative book cash balance is clamped to zero for display and raises an alert, instead of breaking the public page.
- **Anti-abuse (safety config, on by default):**
  - at least one paid game since the last credited deposit before any withdrawal (`WITHDRAW_REQUIRE_PLAY_AFTER_DEPOSIT`)
  - at most 5 withdrawals and $1,000 per 24 h
  - withdrawals rate-limited per account
  - the same two accounts killing each other 10 times in a UTC day raises `suspicious_play` for human review. Enforcement stays a human decision, per spec.
- **Payout feed:** `GET /api/payouts` is the public payout feed: settled withdrawals with amount, transaction hash and time, and no account details.
- **Dev credit:** `pnpm dev:credit <email> <dollars>` credits play-test dollars locally while the devnet faucet needs a human. It refuses to run unless the database is local, `NODE_ENV=development` and the cluster is devnet. The credit is booked as owner capital, so the ledger balances, but reserves show it as unbacked.
- **Acceptance:** the spec's "10 consecutive clean deposit, play, cashout, withdraw cycles with no manual intervention" passes as an automated test against real Postgres and a deterministic fake chain (`paid.test.ts`). It ends with a zero trial balance in both currencies, reserves ≥ 1.0 and no failure alerts. The same run on real devnet is still to do: it needs a funded payer and hot wallet.

## 2026-11-25: Phase 6 (load test): protocol v2 and measurements

- **Protocol v2 (delta bodies):**
  - Every snake record carries its float32 head, mass, angle, value, flags and segment count.
  - The full body (int16 points) and the name are sent only as a keyframe: on first sight, on re-entering view, and every 20 ticks (1 s).
  - Between keyframes the client rebuilds bodies with the same `followChain` the server's `stepSnake` runs, then resizes to the server's exact segment count. A test checks the rebuild stays within int16 rounding of the server body.
  - Safe because WebSocket runs over TCP (ordered, lossless).
- **Pellets and orbs:**
  - Both are int16-quantized and pre-encoded per 512 px cell; a cell is re-encoded only when it changes.
  - Pellets are resent every 6 ticks and orbs every 3, staggered per player so there's no fan-out spike.
  - Orb ids are no longer sent, since the client never used them.
- **Interest box:** cell-aligned, with a half-size of at least 1,200 px. The minimum client zoom is now 0.8 to match.
- **Roster broadcasts removed:** every spawn and death used to send JSON to every player, which was O(players) messages per event and about 32% of server CPU at 300 bots. Names now travel in keyframes.
- **Rate limits:** the HTTP rate limiter no longer counts `/ws` upgrades, which have their own connect limiter. Before this, more than 300 connections a minute from one IP were wrongly refused.
- **Spawn:** spawn rules now query only nearby bodies through the grid (radius 1,400; clearance capped at 1,200). Snakes spawned since the last grid rebuild are included, which fixed overlapping spawns.
- **In-process benchmark at 1,000 players (`tools/bench-arena.ts`):**

  | Metric           | Before     | After       |
  | ---------------- | ---------- | ----------- |
  | Tick p50         | 102 ms     | about 38 ms |
  | Steady p99       | 450–525 ms | about 50 ms |
  | Bytes per player | 359 KB/s   | 48 KB/s     |

  Start-up, with all 1,000 snakes spawning at once, still spikes to about 450 ms.

- **Networked (`pnpm bot-army`, server and bots on this Windows machine):**
  - 200 bots: p50 18 ms, p99 under 50 ms, no drops.
  - 677 bots: p50 70 ms. The event loop is saturated by per-message socket writes (`writev` was 42% of server CPU at 300 bots), and new connections start being refused.
  - The 1,000-bot gate (p99 < 50 ms) does not pass on the `ws` transport on this machine.
- **Next step, blocked on an owner decision:** swap the game socket to uWebSockets.js (as anticipated above), or reduce per-player send rate. uWS isn't published on npm, and installing it from GitHub was refused by the session's permission check.
- **2026-11-25 update:** the owner approved uWebSockets.js (v20.72.0, from GitHub).
  - **How it's wired:**
    - The game socket runs on uWS on `GAME_PORT` (default 8081), via `GAME_TRANSPORT=uws`, the default.
    - Fastify keeps HTTP, and the `ws` route stays on the HTTP port for tests and as a fallback.
    - Both transports share one connection handler (`net/gameSocket.ts`).
    - Inputs from attached players are handled synchronously on the hot path.
    - Slow clients (over 256 KB queued) skip snapshots and resync from the next keyframe.
    - The Docker base is now Debian slim, because uWS ships glibc binaries.
  - **Result on this Windows machine:** at 600 bots, 31% of server CPU is the native send inside uWS, the per-message loopback TCP write the OS charges (about 20–25 µs here). With 1,000 bots × 20 snapshots/s that alone is about 50% of a core, so the 1,000-bot gate still fails here (p50 about 64 ms). This is a Windows syscall cost rather than a library cost; Linux loopback writes are several times cheaper. Running the gate on Linux, as production will be, is the next step.

## 2026-11-25: Phase 7 (practice arena, minimap, mobile, cosmetics)

- **Phase gate exception (owner's decision):** phase 7 started before the phase 6 load gate passed. The 1,000-bot test will run on the first Linux server.
- **Practice arena (`FLAG_PRACTICE_ARENA`, default off):**
  - Each player gets their own arena: one human plus `PRACTICE_BOTS` (default 15) server bots. Sessions are capped at `PRACTICE_MAX_SESSIONS` (default 20), since each one is a full simulation on the main tick loop.
  - "Same map size as paid": the same wall formula, so 16 snakes give the same radius as a paid arena with 16 players.
  - "Wall within 10–15% of paid contraction rate": the practice wall contracts 12% slower (it takes 91 ticks to the paid wall's 80).
  - Everything else follows the spec: no minimap or crown, gross values only, and a countdown that runs but pays nothing. The death screen shows the value greyed and struck through, with a "Play for real: deposit" button.
  - A session ends immediately on disconnect. There's no 30 s grace, because nothing real is at stake.
- **Bots:**
  - A bot is an ordinary player whose connection discards everything, driven by a server-side brain. It obeys identical physics, turn caps and collisions, and steering noise comes from the documented `botNoise` stream.
  - Bots never cash out: refused in code, and tested.
  - Bots never appear in paid arenas: the only place they're created is practice sessions.
  - `PRACTICE_BOT_SKILL` (0–1, default 0.6) sets look-ahead, reaction, aggression and clumsiness. It's the knob for "tune until practice and paid cashout rates are within 10 points". The stats log reports `cashoutRatePct` (paid) and `practiceCashoutRatePct`, so it can be tuned against real data after launch. It can't be tuned before there are real players.
- **Minimap:**
  - The server records head positions (int8, relative to the wall radius) every 10 ticks, and broadcasts the frame from 2.5 s ago once a second, encoded once per broadcast.
  - The crown marks the highest carried value, and no values are sent.
  - The minimap starts collapsed on touch devices and is absent in practice.
- **Controls:**
  - Touch is chosen when `matchMedia('(pointer: coarse)')` matches and the device supports touch. A Controls setting (Auto, Touch or Mouse) in the top bar overrides it and is saved, and changing it reloads the page.
  - Touch layout: a floating joystick on the left two-thirds, anchored where the thumb lands; Boost bottom-right; Cash out directly above Boost.
  - Phones in portrait get a "rotate to landscape" overlay.
  - Audio unlocks on the first gesture, with synthesized cues for cashout, death and the countdown.
- **Cosmetics:**
  - Skins are visual only: no effect on size, speed, hitbox or value.
  - Each skin is bought once with account balance. The money path is one serializable transaction (player → `revenue:cosmetics`), with ownership unique per account and skin. A double click charges once (tested).
  - A new skin applies from the next connection.
  - The skin's wire id travels in keyframes.
  - **Prices are placeholders** ($0.99–$2.99 in `packages/shared/src/cosmetics.ts`). The owner sets the real prices.
- **Feature flags:** they are re-checked on every (re)connect, so a server restart can't leave a stale flag.

## 2026-11-26: Owner payouts and mainnet guard

- **Owner payouts (`FLAG_OWNER_DRAWS`):**
  - Once a day, house revenue (rake, expired gold and cosmetics) not yet paid out is sent as SOL to `OWNER_PAYOUT_ADDRESS`, through the chain outbox.
  - A payout is capped so reserves stay at or above 1.05× everything owed to players (`OWNER_DRAW_RESERVE_BPS`).
  - Only one payout is in flight at a time, conversion uses a fresh price only, the minimum payout is $10, and the house pays the network fee.
  - A payout that fails for good is reversed.
- **Owner-requested address:** the payout address is set in the owner's local `.env` only (it's not secret, but it's configuration, not code).
- **Mainnet guard:** the server refuses `FLAG_MAINNET` unless `COMPANY_NAME` and `COMPANY_ADDRESS` are set. Real-money play shows a named operator and address, as the spec's trust surface requires.

## 2026-11-27: Leaderboard and levels

- **Winnings:** computed from ledger journal entries: net cashouts + fault refunds − stakes. The board can't disagree with real money movement.
- **Board:** all-time and the last 7 days, top 20, cached for 60 s. Only accounts with positive winnings appear.
- **Visibility (opt-out):** players appear by display name only (never email or id). They can hide themselves with "Show my name and winnings on the leaderboard", which is on by default. Opt-out, not opt-in, keeps the board populated for liquidity, and the display name is already shown above the snake in-game.
- **XP:** earned in paid games only (not practice, not guests): 10 per game + 20 per kill + 1 per 10 s alive + 25 for a completed cashout, capped at 500 per game.
- **Levels:** level L starts at 100·L·(L−1)/2 XP. Levels are cosmetic standing: no gameplay or payout effect.
- **Review flag** (spec 11, "statistical flags on leaderboard top"): any all-time top-10 player with 20+ games and at least 80% of games cashed out raises a `leaderboard_review` alert. A human decides on any action.

## 2026-11-27: Feature parity with the competitor (owner's decision)

The owner asked to match Money Slither's feature set: remove what they don't have, add what they do.

- **Removed:**
  - the minimap
  - partial cashout: full cashout only; the settlement functions still support `requested` internally and stay tested
  - spawn protection (`SPAWN_PROTECTION_TICKS = 0`)
  - press-to-start cashout, replaced by **hold Q (or hold the button) for 3 s**; releasing early cancels, with the 1 s cooldown
- **Changed:**
  - a disconnected snake now **stops** and can be killed; it's removed (and spills) after the 30 s grace if there's no reconnect
  - the practice arena is **on by default**, since the competitor has one
- **Kept, as recommended:** refunds on server faults, the public reserves page and payout feed, the net "you receive" figure on the cashout button, and server-authoritative anti-cheat.
- **These override spec sections 3 and 4:** spawn protection, the 30 s keep-moving disconnect rule, and click-to-cash-out.
- **Added for parity (2026-11-27):**
  - **Stake tiers:** $1 / $10 / $100, with $10 replacing the spec's $5. The $10 tier has the same $2 rake cap as the other small tiers.
    - Each tier is its own arena with its own money journal and state file. Every journal is replayed at boot, even for tiers that are switched off.
    - Reconciliation checks the shared in-play liability against all arenas together.
    - $10 and $100 stay behind `FLAG_TIER_10` / `FLAG_TIER_100` (off), and show as "soon" in the lobby.
    - Players switch tier in the lobby, never while alive in their current tier.
  - **Google sign-in:**
    - OAuth code flow with PKCE, with the token exchanged server-side and the ID token checked via Google's `tokeninfo` (audience, issuer, verified email, expiry).
    - State is kept in a signed 10-minute cookie.
    - A first-time Google user completes the same 18+ and Terms steps as email signup.
    - An existing email account is linked by verified email. Google-only accounts can't sign in with a password.
    - It's enabled only when `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `PUBLIC_BASE_URL` and `COOKIE_SECRET` are set.
  - **Lobby:**
    - a display name edit (2–16 characters)
    - a wallet box: balance in $ and SOL, copy deposit address, refresh, add funds, withdraw
    - a Discord button (`DISCORD_URL`)
  - **Add to home screen:** a web manifest plus iOS meta tags. The icons are original, generated by `tools/gen-icons.ts`.

## Money review fixes (2026-11-27)

A review of the money code before merging found five issues. Each fix has a test that fails on the old code.

- **Crash restore double payout.**
  - Every journal event now carries the process's run id and a sequence number. Every arena state snapshot records the journal position it was taken at.
  - On a crash restore, events the previous process journaled after the snapshot are applied: a journaled cashout or fault refund is subtracted from that snake's refund, and gold whose expiry was journaled (event now lists `orbIds`) is not restored.
  - State is also saved right after each paid entry (so a stake that entered after the last 5 s save is refunded) and right before cashouts are journaled (so the snapshot holds every pickup up to the cashout).
  - Deaths and pickups between a snapshot and a crash are still not journaled; the book-vs-game reconciliation alert covers them.
- **Sweeps never move unrecorded SOL.** Before sweeping a deposit address, custody compares its chain balance with what the books expect there (recorded deposits minus settled sweeps and failed-sweep fees). If the chain holds more (a missed webhook), the address is skipped, its recent signatures are queued for deposit processing, and `deposit_unrecorded` alerts if it is still unrecorded after 10 minutes.
- **Fees of transfers that fail on chain are booked.** A transfer that lands with an on-chain error moved nothing but still cost its source the fee: `network_fees` is debited and the source (hot, or custody deposits for a sweep) credited, in the same transaction that marks it failed.
- **Hot wallet sends wait rather than fail.** Before signing a withdrawal, owner payout or hot-to-cold move, the outbox subtracts transfers still in flight from the same wallet and keeps the rent-exempt minimum (890,880 lamports) in the wallet. Hot-to-cold rebalancing never targets below that minimum either.
- **Owner payouts cannot double.** Passes in one process are serialised, and every check (nothing in flight, revenue available, reserves headroom) runs inside the SERIALIZABLE transaction that books the draw, so two processes cannot both draw.
- **Smaller review fixes:**
  - **Stuck settlements alert.** `settlement_unposted` fires when a journaled settlement has waited more than 60 s to post. The in-play reconciliation counts queued value on the game side, so it could never see a queue that does not drain.
  - **State file is durable.** Arena state is written to a temp file, fsynced, renamed over the old one, and the directory fsynced (a no-op on Windows). An unreadable file is renamed to `.corrupt-<time>` and the arena boots without it, with an alert; its value stays in the in-play balance for human review.
  - **Sub-minimum deposits are owed.** The unclaimed deposits account is now a liability (`liability:unclaimed_deposits:SOL`, renamed by migration 007), so reserves and owner-payout headroom count it as owed.
  - **Withdrawals settle against their own reserve.** Each withdrawal's transfer stores what it reserved in withdrawals pending (`reserved_lamports`, backfilled by migration 007), and settlement clears exactly that, so a changed fee estimate never strands lamports.

## Minimap restored (2026-11-27)

The parity pass removed the minimap, but the competitor has one, practice included, so it is back. It works as before: top-left, drawn from a server frame delayed 2.5 s, heads only (no values on the wire), and a crown on the snake carrying the most. It collapses to a button on touch screens. It now shows in the practice arena too.

## Settings menu and spectate (2026-11-28)

- **Settings** (top bar, saved in the browser only): master volume, cash-out / death / countdown sounds on or off, graphics quality (Low: device-pixel ratio 1, no orb glow, no background grid), the connection stats overlay (now off by default) and the controls choice, which moved here from the top bar.
- **Spectate:** the death screen has a Spectate button. The server points a dead player's view at their killer if alive, else the snake carrying the most, and switches when that snake is gone; it ends on respawn. The client follows that snake with the camera. Assumption: watching another snake's live area is normal for this genre; it gives no more than a live player near them would see.

## Lobby redesign (2026-11-28)

The lobby was one small box over the game; the owner found it far below the competitor's. It is now a full-screen lobby over the blurred live arena, in our own look (deep navy, teal-mint accent, gold for money, a two-tone "Snake Arena" wordmark):
- **Left:** a leaderboard card (top five, player count, View leaderboard).
- **Centre:** the play card: level badge and name (guests type one; signed-in players edit theirs inline), XP bar, the $1 / $10 / $100 tier buttons, Play, and the Practice button.
- **Right:** a wallet card (balance in $ and SOL, copy address, refresh, Add funds, Withdraw, the fee line) and an appearance card with a live preview of the equipped skin, drawn by the game renderer.
- **Layout:** it stacks to one column on narrow screens and compacts on short (landscape phone) screens.

Deliberately not copied from the competitor: their name and wordmark, colours, hexagon background, cross-promotion strip and copy.
- **Polish pass (same day):**
  - line icons drawn for the project in place of emoji
  - a header with a welcome line, a SOL price chip and icon buttons for sound, settings, help and FAQ
  - snakes drawn as shaded scale segments (high quality only; Low keeps the flat tube), both in the lobby and in game
  - decorative snakes roaming behind the lobby, from a fixed-seed local PRNG and off when the player prefers reduced motion
  - a connection and ping chip on the play card
  - a "How it works" card, whose third step states the fee
  - card headers with dividers and a soft top highlight

## Electric violet theme, phase 1 of the UI upgrade (2026-11-28)

The owner chose purple and asked for a complete UI upgrade. They also asked to copy the competitor's UI exactly in purple. We match the genre's features and structure but keep our own visual design (recolouring a copied layout is still copying), so the competitor is used only as a checklist of features. The plan and its rules are in the session plan file.

- **Styles moved out of `index.html`:** all colours now come from `src/styles/tokens.css`, and canvas drawing reads the same values from `src/theme.ts`.
  - `src/styles/app.css` holds base, game, panel and modal styles; `src/styles/lobby.css` holds lobby, settings and spectate.
  - The only literal colours left are the white QR tile and the Google and Discord brand buttons.
- **Colour meanings:** gold means money only (amounts, the cash-out button). Violet is the action colour, blue marks practice, red the wall and danger.
- **Logo and icons:** the icon (coiled snake around a gold orb) is now violet and is also the lobby's logo mark and favicon. Theme colour is `#0a0814`.
- **Dialogs:**
  - Escape closes them, Tab stays inside, and focus returns to what opened them.
  - Each has a ✕ button, `role="dialog"` and a blurred violet backdrop.
- **Small fixes:**
  - checkboxes sit next to their labels in every dialog
  - there's a visible focus ring
  - the legal footer is hidden in game (it sat under the cash-out button)
- **Phase 2, lobby completion:**
  - **Total paid to players:** `GET /api/stats/global` returns the sum of net cash-outs (after the fee) from the ledger journal, plus the active player count. It's public and cached for 30 s.
    - The lobby shows it under the grid and counts up on change (no animation under reduced motion).
    - It stays hidden while nothing has been paid out, rather than showing $0.00.
  - **Leaderboard:** amounts are gold (money); the top three get violet rank chips and the leader's row is outlined.
  - **Discord:** the pill sits in the bottom-right corner.
- **Phase 3, in-game visuals** (High quality only; Low keeps the old simple drawing):
  - The wall is an energy barrier: a wide soft glow and a pulsing band around a hard core line.
  - Pellets have a faint halo. Gold orbs bob gently and have a shaded body and a highlight, so money reads differently from food.
  - Boosting snakes shed sparks from the tail. Your own death throws a gold and violet burst.
  - Particles come from a fixed-seed local `Rng`, and are capped at 600.
  - A soft screen vignette.
  - The own snake's pupils look where the player is steering.
  - The camera zooms out smoothly as the snake grows, to at most 0.78×, so the view stays inside the server's interest area.
- **Phase 4, in-game display:**
  - **Top ten:** once a second the server sends `{t:'top', rows, rank, of}`: the arena's ten snakes carrying the most (values already show above every snake), plus the player's own rank. Bots are included.
  - **Kill feed:** `{t:'kill', killer, victim, valueCents}` goes to everyone in the arena when a snake is killed by another (wall deaths aren't announced).
  - **On screen:** your value, rank and time alive under the minimap; the top ten on the right, with your row highlighted; the kill feed at the top centre, 4 entries that fade after 5 s.
  - **Short screens:** the stats move to the bottom centre and the top ten is hidden.
- **Phase 5, screens and dialogs:**
  - **Death screen:**
    - It shows time alive, kills and peak value; the `died` message gained `secondsAlive`, `kills` and `peakCents`, and the server tracks each snake's peak.
    - Its buttons are Play again / Spectate / Lobby.
  - **Cash-out success:** the net amount counts up in large gold, with a gold burst.
  - **Skins dialog:** a grid of cards, each with a live preview drawn by the game renderer. Buying needs a second "Confirm $X" click, because it spends balance and can't be undone.
  - **Withdraw:**
    - Max, a 0–100% slider over the balance, and Paste for the address.
    - The amount is parsed as text to integer cents (no float), and the server still validates everything.
    - A confirmation step states the amount and the shortened address before anything is sent. One `clientKey` per form is kept.
  - **Leaderboard dialog:** restyled as rows, with amounts in gold.
  - **Practice tutorial:** three steps (steer, boost, cash out), shown once per browser. The last step states the fee: 10%, capped at $2, or $5 in the $100 game.
  - **Fee copy:** the client text now names the $10 game, not the old $5 one.
    - Assumption: the Terms (v1) still say "$1 and $5 arenas". Changing them means publishing Terms v2, which every player re-accepts, so that waits for the legal review rather than being edited in place.
- **Polish pass after review:**
  - Pellets use a curated violet/cyan/pink set with fainter halos, instead of a full rainbow.
  - Classic snakes skip the gold hue band, because gold means money.
  - In game the header keeps only sound, settings and sign-out; the top list shows five, plus your row when you're 6th–10th.
  - The minimap has a violet frame and a thin red wall line.
  - The cash-out label is shorter: "Hold Q · you get $X".
  - The practice banner is a small pill at the top.
- **Phase 6, progression:**
  - **Level rewards:** three new reward-only skins: Amethyst (Lv.3), Aurora (Lv.6) and Nebula (Lv.10).
    - Ownership is derived from XP when skins are listed, so there's nothing to grant or revoke. They can't be bought, and the buy route returns `locked` below their level. Never random.
    - Levels and designs are PLACEHOLDERS: owner decision.
    - Using new skins rather than giving away paid ones keeps cosmetics revenue intact.
  - **Lobby:** the XP bar shows the next reward, and signed-in players get a "Your stats" card (games, kills, cash-outs). The skins grid shows locked rewards.
  - **Deferred: public profiles and friends.** Display names aren't unique, so neither a profile URL nor a friend request can name a player unambiguously. They need unique names first (a migration plus a "name taken" error at signup and on rename). Owner decision on whether to require unique names.
- **Phase 7, sound, mobile, speed:**
  - **Sounds:** a gold pickup chime (throttled to one every 90 ms) and a kill sound, each with its own switch in Settings. Still synthesized; music waits for the owner's decision.
  - **Frame rate:** a setting for Match display / 60 / 30. 30 saves battery on laptops and phones.
  - **Phones held upright:** they can use the lobby, and only the game itself asks for landscape. On narrow screens the lobby is one column, the header drops help, FAQ and the price chip, and the welcome line is hidden.
  - **Touch:** the controls are hidden while the lobby is open, the boost button is violet, and the lobby tip describes touch controls on touch devices.

## Unique names, profiles and friends (2026-11-28)

The owner chose unique display names, so a name now identifies exactly one player.
- **Migration 008:**
  - A unique index on `lower(display_name)`.
  - Existing duplicates keep the oldest account's name; later ones get `-<id>` appended, kept within 16 characters.
  - Signup (email or Google) and rename return `name_taken` ("That name is taken. Try another."). Changing only the case of your own name is allowed.
  - Guests in practice can still type any name: they have no account, and paid games are accounts only.
- **Public profiles:**
  - `GET /api/players/:name` returns level, games, kills, cash-outs, net winnings and join date.
  - Players who hide from the leaderboard get 404, so hiding hides the profile too.
  - In the lobby, names on the leaderboard and in the friends list open the profile.
- **Friends:**
  - A `friendships` table holds one row per pair (pending → accepted). Asking someone who already asked you accepts. Limits: 200 friends and 50 open requests, plus the auth rate limit on requests.
  - Remove covers decline, cancel and unfriend.
  - The online dot comes from the live game session (`SessionManager.isConnected`), exposed to account routes through `fastify.isOnline`. The card refreshes every 30 s.

## Clean light theme and real fonts (2026-11-28)

- **Theme:** the owner chose Clean light. It's the default (`<html data-theme="light">`) for the lobby and dialogs.
  - The arena stays dark. Everything drawn over the game (the in-game display, banners, tutorial, death and spectate panels, and the header during play) keeps the dark tokens.
  - `?theme=refined|gold|neon` still previews the other options. Screenshots are in `docs/theme-previews/`.
- **Fonts, self-hosted (no requests to Google):**
  - Inter 4.1, the variable font (SIL OFL), for text, from the official GitHub release.
  - Clash Display, the variable font (ITF Free Font License from Fontshare, free for commercial use), for the wordmark, headings and big numbers.
  - Licences are in `apps/client/public/fonts/`.
  - Small chips and labels stay in Inter, because the display face sets spaces very tight.

## Brand art, sound and direct messages (2026-11-28)

- **Mascot and art:**
  - A glossy violet snake coiled around a gold coin embossed with an "S", modelled and rendered procedurally in Blender 5.2 (Cycles, Standard view transform so brand colours are exact).
  - The script is `tools/blender/mascot.py`. Sources and the `.blend` are in `docs/brand/`.
  - Outputs:
    - the lobby logo mark (`/brand/mark-256.png`)
    - the app icons (the mascot on the light background, with margin for maskable crops)
    - a 1200×630 share card (`/og.jpg`) with Open Graph and Twitter tags
  - The `og:image` URL should become absolute once the domain is known.
- **Sound:** a designed, synthesized set (no audio files).
  - One master bus with a compressor and a generated reverb, so sounds sit in a space instead of beeping.
  - Bell-like FM pickup chimes that climb a pentatonic scale on quick streaks, a cash-out arpeggio with shimmer and a low thump, a punchy kill thud, a swept death, a wooden countdown tick, and a soft button tick.
  - The reverb and noise use a fixed xorshift seed (no `Math.random`).
- **Direct messages** (the owner chose to add them, in migration 009):
  - **Who can message:** only accepted friends; 500 characters of plain text; 20 a minute per sender.
  - **Live notice:** the recipient gets a `{t:'dm', from}` notice on their game socket.
  - **Block:** stops messages both ways, ends the friendship, and refuses new friend requests either way.
  - **Reports:** stored for human review (a message can only be reported by its recipient). Nothing happens automatically.
  - **Warning:** the chat always shows "Never send SOL or share your password".
- **Database pool:**
  - An idle connection dropped by the database used to crash the whole game server, because the pool's error event was unhandled. It's now logged, and the pool reconnects.
  - This was found when a stray process cleanup reset the dev database's connections, and it's now tested.

## Fairness and onboarding (2026-11-28)

- **Spawn shield is back: 1.5 s.**
  - The owner reversed the earlier parity decision. A new snake can't be killed and can't kill for 1.5 s (`SPAWN_PROTECTION_TICKS`).
  - Boosting ends the shield early, so it can't be used to attack.
  - Tested in `arena.test.ts`.
- **Practice difficulty: Training, Normal and Real-speed.**
  - The client sends `{t:'practice', difficulty}`. The server scales the practice bot count and skill by `PRACTICE_LEVELS` in `router.ts`:
    - Training: 40% of the bots at 35% skill.
    - Normal: 70% of the bots at 70% skill (also the default when no difficulty is sent).
    - Real-speed: the full configuration.
  - The level is always shown: on the picker, its note, and the in-game practice banner. Training says plainly that it is easier than real games.
  - New players start in Training. After three finished Training runs the lobby suggests Normal.
  - Paid games never have bots; this only changes practice.
- **Kill replay.**
  - The client keeps the last 3 seconds of what the player saw, about 20 frames a second, and loops it on the death screen.
  - It only replays data the client already had, so it reveals nothing new about other players and needs nothing from the server.
- **Onboarding touches, all honest by design:**
  - **First death (once per browser):** a tip says the gold spilled for other snakes to collect, and that only what you cash out is yours.
  - **First practice cash-out:** says nothing is paid, what a real $1 game would have paid after the fee, and that real games against people are harder.
    - The practice amount is shown muted, never in money gold.
  - **Floating "+$X"** above the snake on every gold pickup.
  - **Screen shake:** a short shake on your kill and your death. It's off under reduced motion, as is the rise of the floating amount.
  - **Touch wording:** the touch cash-out button reads "Hold to cash out" on two short lines, and the tutorial steps describe the on-screen controls. The fee is still stated in the last step.
- **Declined:** making practice deliberately easy without saying so (a "false sense of security"). Every difficulty is labelled, and the easier one says it is easier.

## Trust pages and account safety (2026-11-28)

- **Trust pages** (`/fees`, `/fair-play`, `/status`) are separate light pages (Vite multi-page: `fees.html`, `fair-play.html`, `status.html`), linked from the lobby footer.
  - **Fees:** the fee rule, per-game amounts that get your stake back and that make a profit, a calculator and worked examples.
    - The numbers come from the shared tier table and the same integer rule the server uses.
    - They show the cap honestly: in the $100 game the fee is $5 on any cash-out of $50 or more, so "stake back" there is $105.00.
  - **Fair play:** what decides a game, the five random elements from `docs/CHANCE.md`, what we never do, the player rules, and our live reserves and payouts with Solscan links. It says what reserves prove and what they don't.
  - **Status:** our own live checks (game tick, database, price feed, deposit and withdrawal loops, oldest queued withdrawal) plus incidents written by a person with `pnpm incident`.
    - It says plainly that it runs on our servers. A third-party status page is still a later option.
  - **Hosting:** production static hosting must serve `/fees` from `fees.html` (clean URLs). For nginx: `try_files $uri $uri.html $uri/ /index.html`.
- **The lobby footer was invisible.** It was fixed under the lobby layer, so players never saw the operator name, Terms or payouts. It now ends the lobby's own scroll.
- **Email** (`MAIL_PROVIDER=log|resend|postmark`):
  - `log` (the default) writes messages and their links to the server log.
  - Resend and Postmark are one HTTPS call each, with no SDK. Which provider to use is the owner's choice.
  - Mainnet refuses to boot without a real provider and `PUBLIC_BASE_URL`.
  - Sending never blocks or fails a request.
- **Emailed links:**
  - They are single-use and expire: verify after 48 h, reset after 30 min, address after 48 h.
  - Only the sha256 of each link is stored.
  - Links carry the token in the URL fragment (`/#reset=…`), so it never reaches server logs or Referer headers. The client removes it from the address bar at once.
  - Each kind of email is capped per account per hour.
- **Password reset:**
  - The request answers the same whether or not the email exists.
  - A reset signs out every device, confirms the email, and pauses withdrawals for `SECURITY_FREEZE_HOURS` (24).
  - A signed-in password change signs out the other devices and also pauses withdrawals.
  - Google-only accounts add a first password through the reset link.
- **Two-factor sign-in (TOTP, RFC 6238):**
  - It's optional. When it's on, signing in needs a code after the password (or after Google), through a 5-minute, 5-try ticket in an httpOnly cookie.
  - **Secrets:** sealed at rest with AES-256-GCM under `TOTP_KEY` (required in production).
  - **Replays:** each code works once, because the last used step is stored.
  - **Recovery codes:** ten single-use codes, hashed, work for sign-in and for turning 2FA off. They don't work for withdrawals.
  - **Turning it off:** needs a code, emails the owner, and pauses withdrawals.
- **Withdrawal safety** (`WITHDRAW_SECURITY_HOLDS`, on by default; checked inside the withdrawal transaction):
  - Withdrawals go only to saved addresses, at most 5 per account.
  - A new address needs the emailed confirmation link and can be used `WITHDRAW_ADDRESS_HOLD_HOURS` (24) after it was added.
  - Confirming an address also confirms the email.
  - Withdrawals are refused while paused after a password or 2FA change.
  - With 2FA on, every withdrawal needs a fresh code. Without it, withdrawals over `WITHDRAW_2FA_ABOVE_CENTS` ($50) are refused.
  - A retry with the same client key returns the original withdrawal without asking for a code again.
- **Session list:** the device (from the user agent), the sign-in time and a masked IP, with "Sign out everywhere else".
- **Light theme status colours:** the light theme now has darker success, warning and danger shades, so status text meets WCAG AA on white. Overlays drawn on the arena keep the bright ones.
- **Terms v2 to-do:** mention the address hold, the pause after security changes and the 2FA rule for large withdrawals. Editing v1 would change its hash, so it waits for v2.

## Email provider: Resend (2026-11-28)

- **The owner chose Resend.** `MAIL_PROVIDER=resend` in production. Postmark stays supported as a fallback, and `log` stays the development default.
- **The sender follows Resend's documented rules** (checked against resend.com/docs on 28 Nov 2026):
  - Every request sends a `User-Agent`; Resend refuses requests without one (403).
  - **Idempotency:** each email gets one `Idempotency-Key`, reused on every retry, so a retry after a timeout cannot send it twice. Keys are kept for 24 hours.
  - **Retried:** 429 rate limits (after `retry-after`, up to 10 s), 5xx, 409 `concurrent_idempotent_requests` and network errors. At most 3 tries.
  - **Not retried:** quota 429s (daily or monthly; Resend doesn't queue them) and every other 4xx.
  - **Postmark has no idempotency key,** so only 429 and 503 ("not accepted") are retried there. A timeout or a 502/504 may hide a delivered email.
  - A final failure raises an `email_failed` alert, throttled per provider and failure kind. One bad recipient can't hide an outage. Sending still never fails a player's request.
- **Tags:** each email is tagged with its kind (`verify`, `reset`, `address`, `password_changed`, `two_factor_on`, `two_factor_off`), so the Resend dashboard can filter by type.
- **Config guards:**
  - A real provider needs `MAIL_API_KEY` and a `MAIL_FROM` that isn't a placeholder (`example.com`, `.org` or `.net`, subdomains or quoted values included).
  - Mainnet also refuses Resend's `resend.dev` test sender.
  - `MAIL_REPLY_TO` is optional (a bare address).
- **Tools read `apps/server/.env` with Node's own parser** (`node:util` `parseEnv`, the one `--env-file` uses). This applies to `mail:test`, `incident` and `dev:credit`, so quotes and `# comments` behave as they do in the server.
- **Testing:** `pnpm mail:test <address>` sends one test email with the configured settings. Before a domain is verified, `onboarding@resend.dev` delivers only to the Resend account's own address.
- **Owner setup steps** are in `docs/EMAIL_SETUP.md`:
  - send from a subdomain
  - choose the region when adding the domain
  - add the DKIM, SPF and MX records, then DMARC starting at `p=none`
  - use a sending-only key restricted to the domain
- **Plan:** the Free plan stops at 100 emails a day (and 3,000 a month), which a launch day can exceed. Move to Pro ($20 a month, 50,000 emails, no daily limit) before launch.
- **Not built (ask first):** bounce and complaint webhooks (`email.bounced`, `email.complained`).

## TikTok: free practice mode only, and our first three videos (2026-11-29)

- **The rules (researched 29 Nov 2026 from TikTok's own policy pages):** TikTok treats a real-money skill game as gambling-like "rewarded gaming". Our deposits are in SOL, so crypto rules apply too, and paid creator posts for it count as restricted "real money games" content.
  - **Normal posts that show or promote gambling** are 18+ only and kept off the For You feed. Links or codes to it can get videos removed.
  - **Paid ads** need TikTok sales-rep permission, certification and licences, in about 20 markets only.
- **Decision: TikTok shows the free practice game only.**
  - On screen: no money, SOL, wallet, cash-out or fee, and "Practice mode vs bots" whenever the snakes are bots.
  - Disclosure is turned on, and only adults appear on camera.
  - No link in bio for now, no codes or giveaways, and no paid ads until a lawyer and a TikTok rep have answered the open questions in `docs/marketing/TIKTOK_PLAYBOOK.md`.
- **Coin-free mascot for social:** the brand mark's gold "S" coin is money imagery, so social videos use a variant where the snake coils around a glowing teal food pellet (`docs/brand/mascot-mark-nocoin.png`).
- **Development-only clip recorder** (`?capture=SECONDS`, `apps/client/src/dev/`):
  - **What it does:** starts practice, steers with a simple autopilot (or not, with `pilot=0`), and records the arena canvas as H.264 MP4 through MediaRecorder. It also saves a 250 ms timeline (alive, size, nearby snakes, boosting) to find the action.
  - **What it hides:** the renderer's new `showValues` switch hides dollar labels and the floating "+$" amounts, and our snake is labelled "you".
  - **Where clips go:** a Vite dev-server middleware saves uploads to `data/captures/`. It accepts uploads from this machine only, up to 400 MB.
  - **Production builds:** none of this ships. It's behind `import.meta.env.DEV`, and the plugin applies to `serve` only.
- **Editing pipeline** (`tools/marketing/`): Pillow draws the overlays in the game's own fonts, numpy synthesises our own music and sounds (no licensed tracks), and Blender's sequencer assembles and encodes 1080x1920 H.264/AAC.
  - **Real speed:** clips recorded below 30 fps (the browser drops frames when the machine is busy) are retimed so gameplay always plays at real speed.
  - **Output:** the three videos are in `docs/marketing/videos/`.

## Security headers (2026-11-29)

- **API server:** every response now carries `nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY` and `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`. It only serves JSON and redirects, so nothing needs to load from it. HSTS is sent in production. Tested.
- **Static site:** headers live in `apps/client/public/_headers` (Cloudflare Pages and Netlify read it).
  - The content policy: scripts and fonts from our own origin only, `'unsafe-inline'` for styles only, `connect-src 'self' wss:` for the API and game socket, and no framing.
  - Also set: nosniff, `strict-origin-when-cross-origin`, a Permissions-Policy turning off camera, microphone, location and payment, and HSTS.
  - `vite preview` serves the build with the same headers. The game, sign-in, socket and `/fees` were checked under the policy with no violations.
- **Other hosts** (such as nginx) are covered in `docs/DEPLOY_HEADERS.md`.

## Polish pass: the plan's tiny fixes (2026-11-29)

Items from `docs/IMPROVEMENT_PLAN.md` section 13 that didn't need the owner's input:

- **Money format:** `formatUsd` adds thousands separators (`$2,572.79`). The new `formatSolShort` shows at most 4 decimals ("0.0066 SOL", "<0.0001 SOL") on the wallet card. `formatSol` still keeps every lamport for receipts. Tested.
- **Copy:**
  - "cash-out" is the noun and "cash out" the verb everywhere players read. The Terms are frozen at v1.
  - "Practice for free" and "Skins" replace the longer labels.
  - The signup name field says "Player name (shown to others)", so people know it's public.
  - **The deposit fee line** now states the real break-even amounts ($1.11, $11.11, $105.00). The old "stake ÷ 0.9" was wrong for the capped $100 game.
  - **The "how it works" line** mentions the cap.
  - **The Fair play page** no longer says random parts never decide who gets paid: an equal head-on picks the survivor.
- **Footer:** the operator line is left out until `COMPANY_NAME` and `COMPANY_ADDRESS` are set (`/api/trust` returns null) instead of showing a placeholder.
- **Lobby:**
  - The player-count chip appears from 100 players.
  - Your own leaderboard row is highlighted.
  - The roaming lobby snakes use only on-theme skins (no Toxic green, no money gold).
- **Tab title** follows the state: lobby, "Practice · Snake Arena", "$1 game · Snake Arena", "Watching · Snake Arena".
- **Minimap:** remembers whether it was open.
- **Reconnect:**
  - **Backoff and jitter:** waits about 1.5 s, 3 s, 5 s, then 10 s, each varied by ±25% so one restart doesn't cause retry waves. It resets only on a real session (welcome), not just an open socket.
  - **Visible notice:** a countdown and a real "Retry now" button, above the lobby, readable in both themes.
  - **Sign-in and sign-out** reconnect quietly.
- **Copy safety:** a missing copy key now falls back to a generic message instead of throwing inside the socket handler. The `practice_unavailable` rejection had no text and crashed the handler.
- **Site files:** a branded `404.html` (static hosts serve it for unknown paths), and `robots.txt` (the API isn't crawled; the sitemap waits for the domain).
- **Clean-up:** the first lobby's unused styles and five unused copy keys are gone. Month names and digit grouping use English, to match the page.
- **Still to do** (owner input or bigger changes):
  - US or UK spelling throughout
  - hiding unopened tiers or a "bigger games coming" line
  - Terms v2
  - the tabbed lobby card and settings tabs
  - removing the duplicate header wallet controls
  - your rank when you're outside the top 20
