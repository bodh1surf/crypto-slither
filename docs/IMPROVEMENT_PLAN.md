# Snake Arena: improvement and polish plan

**Date:** 28 November 2026
**Status:** proposal. Nothing marked **NEEDS OK** gets built until the owner says yes.

This plan is the result of:

- a research pass on Money Slither (the competitor)
- a play-through and audit of our own game
- a review of the server's security
- research on marketing channels and ad policies

It covers design, game feel, trust, security, money-making, promotion, and a long list of small fixes.

---

## 0. The short version (the ten things that matter most)

1. **It still reads as "AI-made" because of four tells.** These are the system font, flat generic gradients, no real artwork, and synthesized beeps for sound. The fix is a real display typeface, a proper logo and mascot (Blender renders), recorded or designed sound effects, and fewer, better effects. Section 4.
2. **First impressions in practice are bad.** I died within 3 seconds of spawning about half the time, because spawn protection was removed for parity. New players who die instantly don't come back. Bring back a short spawn shield (about 1.5 s). Also add an honest, clearly labelled **"Training" difficulty** for the first practice games. Section 5.2.
3. **Empty social proof backfires.** "Total paid to players $1.80", "2 players" and "No winners yet" make the site look dead. Hide these numbers until they're impressive, and show activity that's real and growing instead. Section 6.1.
4. **Their marketing engine is search, not ads.** Money Slither has about 30 landing pages aimed at searches ("slither.io with money", "is Money Slither legit", "X vs Y" comparisons) in six languages. We have one page with a one-line description. This is the cheapest big growth lever available. Section 10.
5. **Trust is our biggest advantage, so we should shout about it.** We show the fee in four places, publish proof of reserves and a payout feed, and refund on server faults. Their fee appears only in their Terms. Make "Provably honest" the brand promise, backed by real pages. Section 7.
6. **Friends plus spectate create a cheating risk.** A dead player can watch the arena live and tell a friend where everyone is. Delay spectate in paid games, and flag friends who play the same arena together. Section 8.
7. **Withdrawals need a second factor before real money flows.** That means 2FA, email confirmation of new withdrawal addresses, a hold on new addresses, and password reset. Section 8.4.
8. **Money ideas that don't hurt players.** A membership with a lower fee (already built behind a flag), seasonal cosmetics, private lobbies, tournaments, and a referral program with clear rules. No loot boxes and no "near-miss" tricks. Section 9.
9. **Promotion that's allowed.**
   - Organic gameplay clips on YouTube Shorts, Reddit and X.
   - Creators on Kick and Twitch.
   - Solana community listings, plus crypto ad networks that accept skill gaming.
   - Paid TikTok and Google ads aren't realistic without a licence (section 11.1 has the policy facts).
10. **Dozens of tiny fixes.** Thousands separators on money, the touch cash-out label, consistent wording, the placeholder operator text in the footer, and more. Section 13 has the full list.

---

## 1. Ground rules for this plan

- **Honest persuasion only.** I won't build anything meant to make players believe their chances are better than they are. That rules out:
  - a tutorial or practice tuned to be easier than real play without saying so
  - fake "someone just won $500" pop-ups
  - fake player counts
  - near-miss animations

  What I will do is make the game easy to learn, satisfying to play, and generous with real feedback. A player who understands the game and enjoys it stays longer than one who was tricked, and doesn't file chargebacks or complaints. Every "Training" mode in this plan is labelled as easier than real games, in the game itself.

- **Our own design.** The competitor is a checklist of features and a source of lessons, not a visual template.
- **Ask before adding or removing.** Section 14 lists every proposed addition and removal, and each one needs the owner's OK.
- **The server decides money.** Nothing in this plan moves a money decision to the client.

---

## 2. Research: what Money Slither does, and why it works

This is from their public lobby as a guest, their how-to-play, welcome, Terms and "is it legit" pages, and the owner's screenshots of their signed-in lobby and in-game screens. I couldn't play their practice mode: a guest who clicks Join gets "Sign in to play" straight away. If the owner signs in to their own account in the browser pane, I'll play 20 minutes of practice and add the notes in section 2.6.

### 2.1 Lobby and first impression

| What they do                                                          | Why it works                                                                                  | What I'd do better                                                                                    |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| A big italic serif wordmark with a small tracked tagline              | It looks like a brand, not a template. A serif reads "premium" in a sea of sans-serif games   | We need a real typeface too (section 4.2), our own and not a serif lookalike                          |
| Three columns: leaderboard and friends, play card, wallet and shop    | Everything a returning player needs is above the fold                                         | We have the same structure now. Ours needs density and real data (section 6)                          |
| A player count (12,095) and "Global player winnings $87,645.50"       | **Social proof.** Big numbers say "people play and get paid here"                             | Show our real numbers only once they're meaningful. Until then, show real live activity (section 6.1) |
| A leaderboard with real dollar winnings ($2,572.79 at the top)        | Aspiration: "someone like me made $2.5k"                                                      | Same, and add weekly boards so new players can actually appear                                        |
| A region and ping chip (EU Nuremberg, 32 ms)                          | Shows it's a serious multiplayer service and answers "will it lag?"                           | We have a ping chip. Add regions once there's more than one server                                    |
| Big animated snakes in the background                                 | The lobby feels alive                                                                         | We have roaming snakes. Give them better art and a calmer palette                                     |
| A "More games" strip linking to 20 other money games on a sister site | One account and wallet across a game network, so a player bored of snake stays in the network | A long-term idea, not now (section 14)                                                                |
| A green Join button with glow                                         | One obvious action                                                                            | We have this                                                                                          |

### 2.2 Onboarding

- **No guest play.** Join immediately asks for sign-in (Google or email). That's friction, but it captures an email early.
- **Password rule:** at least 6 characters with an uppercase letter and a number. That's weaker than ours (10+ characters).
- **Signed-in players get Practice mode,** a step-by-step tutorial card in game (seen in the owner's screenshot), and a level badge.
- **Their how-to-play page lists six steps:** account, deposit, choose lobby, play, eliminate, cash out. The welcome page lists five and says Google-only sign-in. The two pages disagree.
- **Lesson for us:** guest practice is a real advantage, because people try before signing up. Keep it, but make the first 60 seconds great (section 5).

### 2.3 Money and fees

- **The fee is 10% of the whole cash-out, stake included.** It's stated only in their Terms; their how-to-play, welcome and "legit" pages don't mention it.
- **Changeable rate:** the Terms let them change the rate, with the rate shown at lobby entry applying.
- **Custodial:** their Terms say they generate and hold each account's Solana key, there is no smart contract, and their servers decide outcomes.
- **Overstated verification:** their "is it legit" page leans on "verify on Solscan", which only proves that deposits and payouts happened, not that games were fair.
- **Lesson for us:**
  - Our fee disclosure is better: four places, "you receive $X" on the cash-out button, and a break-even note.
  - Our proof of reserves is a real thing they don't have.
  - Turn both into visible trust features (section 7), and never overclaim what "on-chain" proves.

### 2.4 Anti-cheat and rules (from their Terms)

- They ban VPNs, bots, teaming and multiple accounts. Penalties are forfeiting the balance and a permanent ban.
- They say they track IP addresses, device fingerprints and whether the tab is focused.
- They say they don't block countries, and the player must confirm play is legal where they live.
- California law, individual arbitration, a one-year claim limit, and liability capped at the greater of fees paid or $100.
- **Lesson for us:** we have server authority, input clamps, flood limits, a collusion pair flag and one session per account. We need multiple-account and bot detection, and clear written rules (section 8).

### 2.5 Marketing (the biggest lesson)

- **The footer is a content engine.** About 30 search-targeted pages:
  - "Real Money Snake Game", "Slither.io With Money", "Play Slither for Money"
  - "Best Real-Money Slither Games", "Games With Real Money", "Play-to-Earn Solana Games"
  - "Crypto Games for $1", "Crypto Games That Pay Instantly", "Verify Crypto Game Payouts"
  - "Is Money Slither Legit?"
  - comparison pages against three named competitors (DamnBruh, Noodle, MoneyRolla)
  - a blog
  - opinion pieces ("Why GTA 6 won't have real money")
- **Six languages:** English, Spanish, German, Polish, French and Romanian, with Spanish pages aimed at specific countries (Venezuela).
- **There's a Discord.**
- **Lesson for us:** people search for "slither.io for money" and "is X legit". Ranking for those searches costs content, not ad money. Section 10 is our version, built on our honest advantages, with no copying of their pages.

### 2.6 Their in-game experience

This is from the owner's screenshots. My own 20-minute play session is pending sign-in.

- **Tutorial card** in practice, with step-by-step tips.
- **Minimap** in the top left.
- **Cash-out button** on the right.
- **Ping and FPS** shown in a corner.
- **Death screen** offering Spectate / Play again / Home.
- **Inline name editing** with a pencil.
- **Level badge** shaped like a shield.
- **Social modal** with leaderboard, search, profile and friends tabs.
- **Settings** split into Game / Account / Legal.
- **Graphics menu** with presets.
- **Sound popover** with per-sound switches.
- **DMs** panel.

We now have most of this. Missing: DMs, a searchable player directory, a graphics preset menu, and more regions.

---

## 3. Our game: an honest audit

These are from playing it at 1600×900, 800×600, a landscape phone (812×375) and a portrait phone (375×812), as a guest and signed in, in practice and in the dialogs.

### 3.1 What's genuinely good now

- **One coherent brand.** The Electric violet theme is applied everywhere through design tokens.
- **Lobby layout.** The three columns cover leaderboard, stats, friends, how it works, the play card, wallet and appearance.
- **In-game display.** Value / rank / time, a top five, a kill feed and a delayed minimap.
- **Visuals.** Shaded scale snakes, a glowing wall, shiny gold, boost sparks, a death burst, and zoom that follows your size.
- **Screens.** Death stats, spectate, a cash-out count-up, skins with live previews, and a withdraw dialog with Max, slider and confirmation.
- **Progression and social.** Level rewards, profiles, friends and online dots.
- **Accessibility basics.** Escape closes dialogs, focus is kept inside them, a focus ring is visible, and reduced motion is respected in the lobby.
- **Back end.** Server authoritative, a double-entry ledger, reviewed money code with tests, proof of reserves, and refunds on server faults.

### 3.2 What still looks or feels cheap (ranked)

1. **Typography.** Everything is the system font (Segoe UI on Windows). The wordmark is the same font made bolder. This is the single biggest "template" tell.
2. **No real artwork.**
   - The logo is a procedural spiral PNG.
   - No mascot, illustrations or OG/share image.
   - The skin previews are code-drawn, which is fine in game but flat in marketing.
3. **Sound.** Synthesized beeps. Real games have weighty pickup chimes, a satisfying cash-out "ka-ching", and ambient hum.
4. **Instant deaths in practice.** No spawn protection, and bots spawn close by.
5. **Empty-looking numbers.** "$1.80 paid", "2 players", "No winners yet", "0 / 0 / 0" stats.
6. **Lobby density.** On desktop the left column becomes a long stack of four cards while the centre is short. Balance it with tabbed or collapsible cards.
7. **The header duplicates the wallet card.** The balance chip and Wallet button repeat what the card shows. Keep one.
8. **Unopened tiers.** "$10 · soon" and "$100 · soon" look unfinished.
9. **Effects compete.** Halos, glows, a vignette, scale highlights and particles are all on at once. Professional games use fewer effects with more contrast.
10. **No loading states.** Cards pop in with no skeletons, and "Disconnected. Reconnecting…" is a plain box.

### 3.3 What's missing compared with a professional real-money site

- **Legal pages and support.** Real static `/terms`, `/privacy`, `/fees`, `/fair-play`, `/responsible-play`, `/faq` and `/support` pages, which search engines need too.
- **Proper sharing metadata.** OG/Twitter cards, structured data and a sitemap.
- **A status page.**
- **Account basics.** Email verification, password reset and 2FA.
- **Safer withdrawals.** A support/contact route and a withdrawal address book.
- **Responsible-play tools.** Deposit limits, cool-off and self-exclusion. These are already built but flagged off.

---

## 4. Design direction: making it look like a real, premium product

### 4.1 Why it reads as AI-made, and the fix for each tell

| Tell                              | Fix                                                                                   |
| --------------------------------- | ------------------------------------------------------------------------------------- |
| The system font everywhere        | One licensed display face for headings and numbers, and one clean text face (4.2)     |
| Gradients on everything           | Flat surfaces, with gradients only on the main call to action and the money moments   |
| Every effect turned on            | An effects budget: only one "hero" effect on screen at a time                         |
| Emoji or generic icons            | Already fixed (custom line icons). Keep stroke weights consistent                     |
| Code-drawn logo                   | A designed logo mark and wordmark, plus a Blender-rendered mascot for marketing (4.4) |
| Beep sounds                       | A designed sound set (4.5)                                                            |
| Template copy ("Welcome, Player") | A consistent brand voice (4.6)                                                        |
| Perfectly symmetric empty layout  | Real data, varied card heights, and one strong focal point (the play card)            |

### 4.2 Typography (**NEEDS OK** to download font files)

- **My recommendation: Clash Display or Satoshi (headings) with Inter (text).** Clash Display is free under the Fontshare licence, Inter under the SIL OFL. Alternatives are Space Grotesk for headings with Inter for text, or Sora with Inter.
- **Self-host the files** in `apps/client/public/fonts/` so visitors' IP addresses don't go to Google.
- **Use tabular numbers** for every money and stat figure.
- **Sizes:** the wordmark at 64–72 px, card titles as 12 px capitals with tracking, money at 40 px.

### 4.3 Colour theme options

**A. Electric violet, refined (my recommendation).** Keep the current tokens, but use them with more restraint:

- dark neutrals (`#0B0A12`, `#14121F`)
- violet only for actions
- gold only for money
- a single cool accent (cyan `#38BDF8`) for practice and info

It's already distinct from the competitor's green, so the work is restraint and typography, not new colours.

**B. Midnight gold.** Near-black with gold as the hero colour. It says "money" loudest, but gold on everything clashes with "gold means money".

**C. Arcade neon.** Deep navy with magenta and cyan, a Tron-like grid floor. Very gamer, but less "trustworthy finance".

**D. Clean light mode.** An optional light lobby (the game stays dark). It's unusual for the genre and looks like a fintech product. Possible as a setting later.

Pick A unless you love another. A full re-skin is cheap now because everything runs through the tokens.

### 4.4 Artwork and Blender (**NEEDS OK**)

- **Mascot.** A 3D snake character in brand violet, with a gold coin it guards. Rendered in Blender as hero art for the lobby header, the social share image, the app icon and ads.
- **Skin showcase renders.** Each skin rendered as a glossy 3D coil for the shop and for marketing posts. The game stays 2D canvas; renders are for the store and promotion.
- **Coin and gold orb model.** For the "Total paid" counter, the cash-out success screen and thumbnails.
- **Background plate.** A subtle 3D arena floor render behind the lobby, replacing the dot grid.
- **Output:** PNG/WebP at 1×/2×, plus 1200×630 OG images and 1080×1920 vertical images for shorts.

### 4.5 Sound design

- **New sounds:**
  - pickup: a soft glassy chime, pitch rising with streaks
  - big pickup: a coin clink
  - boost: a low whoosh loop
  - kill: a punchy thud with a sparkle
  - death: a short downward sweep
  - cash-out complete: a register "ka-ching" with a sub thump
  - UI click: a subtle tick
- **Optional music** (**NEEDS OK**): one ambient lobby loop and one in-game low-intensity loop, from a royalty-free library or commissioned.
- **Mixing:** all sounds go through one master bus (the volume setting), each has its own switch, and there's a mute icon in the header.

### 4.6 Voice and copy

- Short, confident, plain. "Hold Q · you get $0.90" style everywhere.
- **US English throughout.** Today the copy mixes in "colours" and other British spellings.
- **One spelling** for "cash out" (verb) and "cash-out" (noun).
- No hype words like "insane" or "guaranteed", and never "win guaranteed", "easy money" or "risk-free".

---

## 5. Game feel and onboarding (the first 60 seconds)

### 5.1 Goals

- A guest goes from landing to playing in under 5 seconds (it's already one click to practice).
- They survive their first 20 seconds most of the time.
- They understand cash-out by the end of the first game.

### 5.2 Changes

1. **Bring back the spawn shield** (**NEEDS OK**, since this reverses a parity decision).
   - 1.5 s, visible shimmer, ends early on boost. The code still exists behind `SPAWN_PROTECTION_TICKS`.
   - The reason: instant deaths are the top cause of first-session churn, and they feel unfair, which hurts trust in a money game.
2. **A "Training" practice difficulty** (**NEEDS OK**). Practice gets a selector: **Training** (slower, fewer, gentler bots), **Normal** and **Real-speed**. Rules for it:
   - "Training is easier than real games" is shown every time it's selected.
   - A new guest's first practice game starts in Training, and after two games we suggest Normal.
   - Real-speed matches paid-game pace and bot aggression.
   - This is the honest version of "make it easy at first": the player knows.
3. **Spawn placement.** Spawn away from other heads, which the server algorithm already does. Also tune bots so they don't target a brand-new snake for its first 3 s. That applies in practice only, and paid games never have bots.
4. **Tutorial.** Keep the three steps (steer, boost, cash out). Add a fourth on the first death: "Your gold spilled. Another snake can take it, so cash out before you get greedy."
5. **First cash-out moment.** The first successful cash-out in practice gets the full gold burst and a "That's how you'd bank it" card, showing what a real $1 game would have paid after the fee.
6. **Kill feedback.**
   - a small screen shake (off under reduced motion)
   - a "+$X" floating gold number when you collect spilled gold
   - a kill-streak counter
7. **Death fairness.** The death screen gets a 3-second **kill replay**: a mini-view of the last 3 s, from data the client already has. Players accept deaths they can see.
8. **Camera.** Smoothing on turn and slightly more look-ahead in the direction of travel.
9. **Mobile.**
   - The joystick's resting position appears where the thumb lands.
   - Bigger boost and cash-out buttons on small phones.
   - The cash-out button reads "Hold to cash out" on touch, not "Hold Q".
   - Haptic tick on pickup where the device supports it.

---

## 6. Lobby and screens, detailed

### 6.1 Social proof: honest and alive

- **Hide counters until they're real.** "Total paid to players" stays hidden below a threshold (say $1,000). The player-count chip is hidden below 100.
- **Real live activity:**
  - "N playing now" (live sockets)
  - "Last cash-out 3 min ago · $4.20", from the real payout feed
  - a ticker of recent real cash-outs (names only if the player shows on the leaderboard)
- **Empty leaderboard:** "Season 1 starts now — top 10 this week win a Season 1 badge" (a cosmetic badge, **NEEDS OK**), instead of "No winners yet".
- **Stats card at zero:** show "Play your first game" with an arrow to Play, not "0 0 0".

### 6.2 Layout and density

- **Left column:** Leaderboard, with Friends and Your stats as **tabs in one card**, and How it works collapses after the first game. This keeps the three columns even.
- **Header:** remove the duplicate balance chip and Wallet button (the wallet card covers them). Keep a compact balance pill only in game.
- **Tiers:** hide unopened tiers. Show $1 only, plus a quiet "Bigger games coming" line, until $10 opens.
- **Loading states:** skeleton shimmer on cards while data loads, and a branded reconnecting banner.

### 6.3 Screens

- **Death screen:** the kill replay (5.2.7), stats, "Best this session", and a one-tap Play again (also on Space).
- **Cash-out success:**
  - the amount counting up
  - a breakdown: you carried, the fee, you got
  - the session total
  - "Share" (**NEEDS OK**): makes a share card image
- **Wallet:**
  - **Deposit:** one-tap copy, a QR code, the minimum, an expected-time line, and live "waiting for deposit…" status.
  - **Withdraw:** an address book, a confirmation step and a status timeline.
- **Settings:** split into tabs (Game / Sound / Graphics / Account / Legal), with graphics presets (Low / Medium / High / Ultra).

---

## 7. Trust: make honesty the brand

- **A Fair play page:**
  - Plain-English rules.
  - What decides a game: skill, server authority, and the small random parts listed in `docs/CHANCE.md` (spawn spot, pellet layout, head-on ties).
  - What we never do: no house bots in paid games, no rigging, no near-miss tricks.
- **Fees page:** the fee, the caps, a break-even calculator ("cash out at least $1.12 in a $1 game to profit"), and worked examples.
- **Reserves page:**
  - Our hot wallet address, cash and liabilities, the ratio and the payout feed, with Solscan links.
  - Say exactly what this proves (we hold enough to pay everyone) and what it doesn't.
- **Status page:** uptime and incident history. Use a third-party status page (**NEEDS OK**).
- **Support:**
  - a contact form or email
  - a promised response time
  - a "refund on server fault" policy written in plain words (it's already true in code)
- **Badges in the footer:** "Fee shown before you play", "Proof of reserves", "Refunds on server faults". Each links to its page.

---

## 8. Security and anti-cheat (server side)

### 8.1 What's already strong

- **Movement and money:**
  - The server is authoritative: the client sends only steering intent, and turn and speed are clamped.
  - All money is in integers, in a double-entry ledger, append-only, with idempotent posts.
  - Crash recovery won't double-pay (fixed in review), and the withdrawal outbox never retries blind.
- **Connections:**
  - one session per account
  - a 60 messages-per-second flood limit
  - limits on connections, sign-in, deposits and withdrawals
- **Information:**
  - Snapshots only cover an interest area, so no map hack beyond what you could see anyway.
  - The minimap is delayed 2.5 s.
- **Cheating signals:**
  - A collusion flag for repeated kills between the same pair.
  - Withdrawals require a game played since the deposit.

### 8.2 New risks we created, and fixes (**NEEDS OK** where marked)

1. **Spectate plus friends lets a dead player call out positions.**
   - Fix: in paid arenas, spectate is delayed 3 s (like the minimap) and only follows your killer.
   - Flag accounts that are friends **and** in the same paid arena at the same time, for review (not a ban).
2. **The kill feed and top 10 reveal who is rich.** That's acceptable and the competitor does it too, but don't show positions.
3. **Guests can use any name in practice,** including a registered one. Reserve registered names, or tag guest names with "(guest)".

### 8.3 New anti-cheat measures

- **Bot detection** (statistical, flag-only):
  - reaction-time distribution
  - turn-angle entropy
  - inhumanly perfect pathing
  - 24/7 play patterns
  - no mouse jitter
  - These feed a review queue, never an automatic ban.
- **Multiple accounts** (**NEEDS OK**, privacy implications): link accounts by deposit source wallet, withdrawal address, IP (hashed) and device signals. Flag when two linked accounts play the same arena, or when one dumps chips to the other.
- **VPN policy** (**owner decision**): the competitor bans VPNs. My recommendation is not to ban them outright, since many honest players use them. Use them as a risk signal combined with the others.
- **Chip dumping:** we already have the pair-kill flag. Add a "value transferred between the same pair" total per day.
- **Client integrity:** not worth heavy obfuscation, because the server is authoritative. Add basic bundle minification and a protocol version check, which we already have.

### 8.4 Account and withdrawal security (before mainnet)

- **Email verification** on signup.
- **Password reset** by email. This needs an email service (**NEEDS OK**: Postmark, SES or Resend).
- **2FA (TOTP)** optional for everyone. Required for withdrawals over $50 or after a new-device sign-in.
- **Withdrawal address book:** new addresses need an email confirmation link and a 24 h hold. Changing the email or password freezes withdrawals for 24 h.
- **New-device sign-in alerts** by email.
- **Session list** with "sign out everywhere".

### 8.5 Infrastructure hardening

- **Security headers:** a CSP, `frame-ancestors 'none'`, HSTS, `X-Content-Type-Options` and `Referrer-Policy`. None are set today (I checked). This is small; I'll do it in the tiny-fixes pass.
- **DDoS:** put Cloudflare in front of both the website and the game socket.
- **Secrets:**
  - The hot wallet key moves to KMS or an HSM, not a file on disk.
  - The cold wallet is a multisig (Squads), never on the server.
  - `.env` is replaced by a secret manager on the host.
- **Dependencies:** `pnpm audit` in CI, Renovate updates, and the lockfile policy (already on).
- **Admin tooling:**
  - a small admin page behind 2FA and an IP allowlist
  - review queues (alerts, collusion and bot flags)
  - replay viewer, freeze account, refund tools
  - every action logged in the ledger journal or an audit table
- **Backups:** Postgres point-in-time recovery, journal files off-host, and a tested restore.
- **Monitoring:** error tracking (Sentry or a self-hosted equivalent), uptime checks, alert webhooks (already built) wired to Discord or Telegram.

---

## 9. Making more money (without hurting players)

| Idea                          | How it earns                                                                           | Effort                                 | Notes                                                                    |
| ----------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------ |
| **Membership** ("Arena Pass") | A monthly fee, then the rake drops from 10% to 5%                                      | Small (`FLAG_MEMBERSHIP` exists)       | Rewards regulars. Must show the fee and break-even clearly. **NEEDS OK** |
| **Seasonal cosmetics**        | Skins, trails, death effects and name colours, sold for 4–8 weeks                      | Medium                                 | Cosmetic only. No loot boxes and no random packs                         |
| **Season pass (cosmetic)**    | Paid track of cosmetic unlocks by XP                                                   | Medium                                 | Free track too. Never affects gameplay                                   |
| **Private lobbies**           | A host fee, or a rake on private games                                                 | Medium (`FLAG_PRIVATE_LOBBIES` exists) | Friends' games and streamer events                                       |
| **Tournaments**               | Entry fees into a fixed prize pool, minus a fee                                        | Large (`FLAG_TOURNAMENTS` exists)      | Scheduled events drive return visits                                     |
| **Higher tiers** ($10, $100)  | Bigger rake per game, within the caps                                                  | Small (flags exist)                    | Open when player counts support it                                       |
| **Referral program**          | The referrer gets cosmetics or a small share of rake from referred players for 90 days | Medium                                 | Clear rules, 18+, no paying for deposits. Check local law                |
| **Creator codes**             | Revenue share for streamers                                                            | Small                                  | Pairs with marketing (section 11)                                        |
| **Sponsorship**               | Solana projects sponsor tournaments or skins                                           | Small                                  | Later                                                                    |
| **Game network**              | More games on one wallet, like the competitor's sister site                            | Very large                             | Long term                                                                |

**I won't build:** loot boxes, random reward spins, "streak about to expire" pressure on deposits, fake scarcity timers, or any "deposit now" nudge triggered by a loss.

---

## 10. Search and content (the biggest cheap lever)

**NEEDS OK** for the content plan. I can write and build the pages. The content must be our own, honest and accurate.

- **Static, fast pages** with their own titles, descriptions and share images, plus structured data (`VideoGame` and `FAQPage`).
- **Core pages:**
  - `/how-to-play`
  - `/fees` (with the break-even calculator)
  - `/fair-play`
  - `/reserves`
  - `/payouts`
  - `/faq`
  - `/responsible-play`
  - `/terms`
  - `/privacy`
  - `/about`
- **Pages aimed at searches** (written for people, not keyword stuffing):
  - "snake game for real money"
  - "slither io with money"
  - "skill games that pay in crypto"
  - "Solana games that pay instantly"
  - "how to verify a crypto game's payouts", using our reserves page as the honest example
  - "is Snake Arena legit": point to the reserves, fee disclosure, refunds and support
- **Comparison pages:** factual and fair, linking to public Terms, and never disparaging. Check UK/EU comparative-advertising rules first (**owner decision**).
- **Languages:**
  - Start with Spanish and Portuguese (large Solana and gaming audiences), then German and French.
  - The client already uses `t()`, so the game UI can be translated.
  - Page translations need a fluent reviewer.
- **Technical:**
  - a sitemap, `robots.txt` and canonical URLs
  - fast first paint for the lobby (the lobby is the landing page)
  - a server-rendered or static HTML shell with real text, so search engines see content, not just a canvas

---

## 11. Promotion

### 11.1 The facts on ad platforms (checked 28 Nov 2026)

- **TikTok:**
  - The ads policy has a "Gambling and Games" section that includes "rewarded gaming": skill games with real-money rewards.
  - Advertisers must pass TikTok's certification and follow local law. Without a licence, certification isn't realistic.
  - TikTok's Community Guidelines also ban content that markets gambling or gambling-like activities. Organic posts that push "play for money" can be removed and the account banned.
- **Google Ads:** "pay-to-enter multiplayer games with a prize where skill decides" is an allowed category, but only where local law doesn't treat it as gambling. Certification rules were tightened in 2026.
- **So:** paid TikTok and Google ads are off the table until there's a licence and certification. Don't target under-18s anywhere.

### 11.2 What to do instead

1. **Gameplay clips on YouTube Shorts, Instagram Reels and X:**
   - Show the game, skill and big plays: "1v1 head-on at the wall", "cashed out at the last second".
   - Keep "for money" in the profile and site rather than in every clip.
   - Mark the account 18+ where possible.
   - Clip tooling: "save last 15 s" in game (**NEEDS OK**, built with the browser's MediaRecorder on the canvas).
2. **Creators on Kick and Twitch.** Kick allows this category. Give creators codes (section 9) and sponsored tournaments.
3. **Discord.** The real community hub: weekly tournaments, highlight channels, support.
4. **Reddit and crypto communities.** Solana gaming subreddits, Solana ecosystem directories, wallet app listings (Phantom and Solflare dApp directories).
5. **Crypto ad networks** that accept skill gaming (for example Coinzilla, Bitmedia, A-Ads). Check each network's policy, and target 18+ and allowed regions.
6. **Press and listings.** Web3 gaming directories, "best real-money games" roundups, and our own launch post.
7. **Creative assets (Blender, NEEDS OK):**
   - a mascot intro animation (5 s)
   - skin turntable renders
   - share cards for big cash-outs (opt-in)
   - vertical 1080×1920 clip templates with our branding
   - These are ads for allowed channels only.

### 11.3 Responsible marketing rules (protect the business)

- "18+" and "Skill game: you can lose your stake" on every ad and landing page.
- No implying easy money, no "quit your job" angles, no targeting financial-distress keywords.
- No paid influencers who are under 25 or have a young audience. That's a common rule in regulated markets and good protection here.

---

## 12. Performance and reliability

- **Effect budget:** High quality costs well under 5 ms of frame time with 30 snakes in view. Measure with the stats overlay and Chrome profiler.
- **Graphics presets:** Low, Medium and High. Ultra is optional, with a WebGL renderer later if needed.
- **Server:** run the 1,000-bot load test on the production Linux host before launch (already planned). Add a per-arena player cap as a safety net.
- **CDN:** static assets on a CDN, the game socket direct or proxied through Cloudflare.
- **Real error tracking and uptime monitoring** (section 8.5).

---

## 13. Tiny fixes (the "polish everything" list)

These are all small, and I'll do them in one pass. Items marked * need the owner's input.

**Money and numbers**

1. Add thousands separators to money: `formatUsd` shows `$2572.79`, and it should be `$2,572.79`. The fix goes in shared, display only, with a test.
2. Show the SOL equivalent with sensible precision ("0.0067 SOL", not "0 SOL").
3. Show "—" when the SOL price is stale, with a tooltip saying why (partly done).

**Copy**

4. One spelling for "cash out" (verb) and "cash-out" (noun). Today it's a mix, 13 and 13.
5. US English throughout ("colors", not "colours"), or UK throughout*.
6. On touch, the cash-out button should say "Hold to cash out", not "Hold Q".
7. Footer: hide the operator line until `COMPANY_NAME` is set, rather than showing the placeholder "Example Operator Ltd (dev)".
8. "Skins (visual only)" becomes "Skins". The "never changes speed or value" line stays as a subtitle.
9. Placeholders: "Your name" in the lobby and "Display name" in signup should match.
10. "Practice (free, bots)" becomes "Practice for free".

**Lobby**

11. Hide the "2 players" chip under 100, and the "Total paid" counter under the threshold (section 6.1).
12. Merge Leaderboard / Friends / Your stats into one tabbed card (section 6.2).
13. Remove the duplicate balance chip and Wallet button from the header in the lobby.
14. Hide unopened tiers, or show one "Bigger games coming" line*.
15. Add skeleton loading states on cards.
16. The roaming lobby snakes use only theme-coherent skins (no Toxic green).
17. The page title updates with state, for example "Snake Arena — $1 game".

**In game**

18. Spawn shield back* (section 5.2).
19. Floating "+$X" text when collecting spilled gold.
20. A kill-streak counter in the stats panel.
21. Apply reduced motion in game too: no screen shake, and fewer particles.
22. Minimap toggle: remember it collapsed or open.
23. Cash-out button: a progress ring while holding, plus the countdown number.

**Dialogs**

24. Restyle the deposit dialog. It's an older layout: QR card, copy button, waiting status.
25. Render the Terms and FAQ viewers as nicely typeset text.
26. Leaderboard dialog: highlight your own row and show your rank even when you're not in the top 20.
27. Settings tabs and graphics presets (section 6.3).

**Technical**

28. Security headers (section 8.5).
29. OG/Twitter share tags, an OG image, and a better meta description (no "regulated/licensed" wording).
30. `robots.txt`, `sitemap.xml`, and a branded 404 page.
31. Use a relative time for "Playing since" (for example "since November 2026").
32. A branded reconnect banner with automatic retry and a countdown.
33. Remove the old `.lobby-name`, `.lobby-wallet` and `.mini-board` styles left over from the first lobby.
34. Terms v2 to fix "$5 arenas"*, which needs players to re-accept.

---

## 14. Proposed additions and removals (owner decides)

### Additions (each **NEEDS OK**)

| #   | Addition                                                                | Why                                            | Size                       |
| --- | ----------------------------------------------------------------------- | ---------------------------------------------- | -------------------------- |
| A1  | Real fonts (download OFL / Fontshare files)                             | The biggest "professional" upgrade             | S                          |
| A2  | Blender mascot, logo render, skin renders, OG images                    | Real brand art                                 | M                          |
| A3  | Designed sound set (and optional music)                                 | Game feel                                      | M                          |
| A4  | Spawn shield 1.5 s back                                                 | Fair first seconds; reverses a parity decision | S                          |
| A5  | Practice difficulty (Training / Normal / Real-speed), honestly labelled | Onboarding                                     | M                          |
| A6  | Kill replay on the death screen                                         | Perceived fairness                             | M                          |
| A7  | Live activity ("N playing now", recent real cash-outs)                  | Honest social proof                            | S                          |
| A8  | Season 1 weekly leaderboard badge (cosmetic)                            | Gives new players a reason to compete          | S                          |
| A9  | Fees page with break-even calculator, Fair play page, Status page       | Trust                                          | M                          |
| A10 | Static legal and help pages plus search pages (Spanish first)           | Search growth                                  | L                          |
| A11 | Email service: verification, password reset, alerts                     | Account safety                                 | M                          |
| A12 | 2FA, withdrawal address book with 24 h hold, session list               | Money safety before mainnet                    | M                          |
| A13 | Bot detection and multi-account linking (flag-only, review queue)       | Anti-cheat                                     | L                          |
| A14 | Admin review page                                                       | Operating the site                             | M                          |
| A15 | Clip capture ("save last 15 s") and share cards                         | Organic marketing                              | M                          |
| A16 | Membership (5% rake), private lobbies, tournaments (flags exist)        | Revenue                                        | M–L                        |
| A17 | Referral and creator codes                                              | Growth                                         | M                          |
| A18 | Settings tabs and graphics presets                                      | Polish                                         | S                          |
| A19 | Regions (more servers)                                                  | Ping for non-EU players                        | L (hosting)                |
| A20 | DMs between friends                                                     | The competitor has them                        | M (plus moderation burden) |

### Removals or reductions (each **NEEDS OK**)

| #   | Remove or change                                                              | Why                                                                                                                     |
| --- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| R1  | **DMs: don't build them** (the competitor has them)                           | Moderation, harassment, scams ("send me SOL") and collusion risk. Friends plus Discord covers it                        |
| R2  | **Friends: keep them, with the collusion flag** (section 8.2), or remove them | They add social glue but also a teaming risk. My recommendation is to keep them and flag friends in the same paid arena |
| R3  | Spectate in paid games: delayed 3 s, killer only                              | Anti-collusion                                                                                                          |
| R4  | Hide unopened tiers                                                           | Looks unfinished                                                                                                        |
| R5  | Duplicate header wallet controls                                              | Clutter                                                                                                                 |
| R6  | Some effects on High (vignette or pellet halos, one of them)                  | An effects budget looks more professional                                                                               |
| R7  | Stats overlay (rtt, div, ticks) moved to a hidden "Developer" setting         | Normal players never need it                                                                                            |

---

## 15. Order of work (once approvals are in)

1. **Week 1, polish and fairness:**
   - the tiny fixes (section 13), security headers, money formatting, touch label, footer
   - spawn shield (A4), live activity (A7), hiding empty numbers
2. **Week 1–2, brand:** fonts (A1), the Blender art set (A2), sound set (A3), and theme refinement A (restraint pass).
3. **Week 2, onboarding:** practice difficulty (A5), the fourth tutorial step, the first cash-out moment, kill replay (A6).
4. **Week 2–3, trust and accounts:** the Fees, Fair play and Status pages (A9), the email service (A11), 2FA and withdrawal safety (A12).
5. **Week 3–4, anti-cheat and operations:** spectate and friends collusion measures (R2, R3), bot and multi-account flags (A13), the admin page (A14).
6. **Week 4+, growth:** search pages and Spanish (A10), clip capture (A15), Discord, creator codes (A17).
7. **Before mainnet:**
   - load test on the real server and the devnet deposit test
   - legal review and Terms v2
   - operator details and real skin prices
8. **After launch, revenue:** membership, private lobbies, tournaments, higher tiers (A16).

---

## 16. How we'll know it's working (privacy-respecting analytics)

Use **first-party, cookie-less** analytics, counted on our own server or with a privacy-friendly tool such as Plausible (**NEEDS OK**). Track these:

- **Landing to first practice game:** % and seconds.
- **Survival:** % of first practice games lasting over 20 s.
- **First cash-out:** % of first sessions that complete a practice cash-out.
- **Guest to signup:** %.
- **Signup to first deposit:** %. Watch it, but don't optimize it with pressure.
- **Retention:** day-1 and day-7 return rate.
- **Paid games per player per week.**
- **Fairness complaints and support tickets per 1,000 games.**
- **Cash-out rate in paid games.** The share of entries that end in a cash-out. Publish it; transparency is the brand.

---

## 17. Open questions for the owner

1. **Name.** The final product name, which the logo, domain and pages depend on.
2. **Theme.** Refined Electric violet (my pick), or another option from section 4.3?
3. **Fonts.** OK to download Clash Display or Satoshi (Fontshare licence) and Inter (OFL) into the repo?
4. **Blender.** OK to make the mascot, logo render, skin renders and share images?
5. **Spawn shield.** OK to bring back 1.5 s? It reverses the parity decision.
6. **Practice difficulty.** OK to add Training / Normal / Real-speed, honestly labelled?
7. **Friends and DMs.** Keep friends with the collusion flag, and don't build DMs?
8. **VPNs.** Ban like the competitor, or treat as a risk signal (my pick)?
9. **Email provider.** Which one, for verification, password reset and alerts? It needs a domain.
10. **Membership price.** If we turn it on, for example $9.99/month for a 5% rake.
11. **Search content.** OK to write the pages? Which languages after Spanish? Should we do comparison pages at all?
12. **Their practice mode.** Sign in to your Money Slither account in the browser pane if you want me to play 20 minutes of their practice and add notes (section 2.6).
13. **Budget.** Is there any budget for hosting several regions, a status page, an email service, music licences or creator sponsorships?

Sources for section 11.1:

- [TikTok ads policy: Gambling and Games](https://ads.tiktok.com/help/article/tiktok-ads-policy-gambling-and-games)
- [TikTok reaffirms ban on gambling and sweepstakes promotions (Covers, Nov 2026)](https://www.covers.com/industry/tiktok-reaffirms-ban-on-gambling-sweepstakes-promotions-nov-6-2026)
- [How TikTok's gambling ban compares to other social networks (Sweepsy)](https://www.sweepsy.com/news/tiktok-gambling-ban-sweeps/)
- [Google Ads: Gambling and games policy](https://support.google.com/authorizedbuyers/answer/7450776)
- [Google Ads: certification eligibility update (July 2026)](https://support.google.com/adspolicy/answer/17199930?hl=en)
