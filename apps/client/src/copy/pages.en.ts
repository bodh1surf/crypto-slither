/**
 * Strings for the public trust pages: /fees, /fair-play and /status. Merged into `en`.
 * Rule: say exactly what is true, including what costs players money.
 */
export const pagesEn = {
  pgBack: 'Back to the game',
  pgNavLabel: 'Fees, fair play and status',
  pgNavFees: 'Fees',
  pgNavFair: 'Fair play',
  pgNavStatus: 'Status',
  pgNavTerms: 'Terms',
  pgTrustFee: 'Fee shown before you play',
  pgTrustFair: 'Fair play',
  pgTrustStatus: 'Status',

  // ---- 404
  pg404Title: 'Page not found',
  pg404Lead: 'That page doesn’t exist, or it has moved. The game is one click away.',
  pg404Play: 'Go to the game',

  // ---- /fees
  pgFeesTitle: 'Fees',
  pgFeesLead:
    'One fee, shown before you play: we keep 10% of each cash-out, up to a cap. There are no other fees from us.',
  pgFeesHowTitle: 'How it works',
  pgFeesHow1:
    'You pay the stake to join a game. It becomes your snake’s value, so you start carrying it.',
  pgFeesHow2:
    'Collect gold from other snakes to grow your value. To cash out, hold the button for 3 seconds and stay alive.',
  pgFeesHow3:
    'When a cash-out completes we keep 10% of the whole amount, your stake included, up to the cap. The rest goes to your balance. The fee is worked out in whole cents, rounded down, so rounding favours you.',
  pgFeesHow4:
    'If you die before cashing out, everything you carried spills as gold for other players, stake included.',
  pgFeesTableTitle: 'Each game',
  pgFeesColGame: 'Game',
  pgFeesColFee: 'Fee',
  pgFeesColEven: 'Stake back at',
  pgFeesColProfit: 'Profit from',
  pgFeesTableNote:
    'The smallest cash-out that returns your stake after the fee, and the smallest that makes a profit.',
  pgFeesGame: '{stake} game',
  pgFeesNotOpen: 'not open yet',
  pgFeesRate: '10%, max\u00a0{cap}',
  pgFeesCalcTitle: 'Calculator',
  pgFeesCalcGame: 'Game',
  pgFeesCalcAmount: 'Cash-out amount in dollars',
  pgFeesCalcFee: 'Fee',
  pgFeesCalcGet: 'You receive',
  pgFeesCalcVs: 'Compared with your {stake} stake',
  pgFeesCalcMin: 'The minimum cash-out is {min}.',
  pgFeesCalcBad: 'Enter an amount, for example 1.50.',
  pgFeesExamplesTitle: 'Examples',
  pgFeesExample: 'In the {stake} game, cashing out {gross}: fee {fee}, you receive {net} ({diff}).',
  pgFeesOtherTitle: 'Everything else',
  pgFeesOther1:
    'Deposits: no fee from us. Your wallet pays the usual Solana network fee to send, a fraction of a cent.',
  pgFeesOther2:
    'Withdrawals: no fee from us. The Solana network fee, a fraction of a cent, comes out of the amount sent.',
  pgFeesOther3:
    'Gold nobody collects within 5 minutes goes to us, and so does a leftover below the minimum cash-out.',
  pgFeesOther4: 'If our server fails during your game, your stake is refunded with no fee.',
  pgFeesOther5: 'Practice is free and pays nothing. Skins are cosmetic and optional.',

  // ---- /fair-play
  pgFairTitle: 'Fair play',
  pgFairLead:
    'Your result depends on how you play. Here is exactly what decides a game, the few small things that are random, and what we never do.',
  pgFairDecidesTitle: 'What decides a game',
  pgFairDecides:
    'How you steer, when you boost, which fights you take and when you cash out. Every movement, collision and payout is worked out on our server 20 times a second, the same way for everyone. Your browser only sends the direction you’re steering and whether you’re boosting.',
  pgFairChanceTitle: 'The only random parts',
  pgFairChanceLead:
    'None of these pays anyone directly. The rare equal head-on decides which snake survives, and the other’s gold spills for anyone to collect. Each comes from a seeded random generator whose seed is logged, so any game can be replayed exactly.',
  pgFairSpawn: 'Where you appear',
  pgFairSpawnA:
    'A spot that passes our safety rules: space around it and away from the wall. Everyone gets the same stake and the same 1.5-second spawn shield.',
  pgFairFood: 'Where food appears',
  pgFairFoodA: 'Food makes you longer. It is never money.',
  pgFairTie: 'Equal head-on collisions',
  pgFairTieA:
    'When two snakes of exactly the same size meet head-on, one survives at random. It’s rare, because size changes with every bite. The loser’s gold spills for anyone to collect; it isn’t paid to the winner.',
  pgFairScatter: 'Where spilled gold lands',
  pgFairScatterA: 'Gold is spread around the snake that died. The total is exact.',
  pgFairBots: 'Practice bots',
  pgFairBotsA: 'Practice bots steer with a little noise. Bots never play in paid games.',
  pgFairNeverTitle: 'What we never do',
  pgFairNever1: 'No bots or house players in paid games. You only play against people.',
  pgFairNever2: 'No adjusting outcomes, speeds or odds for anyone, and no “near-miss” tricks.',
  pgFairNever3: 'No hidden fees. The cash-out fee is the only one, and it’s shown before you play.',
  pgFairNever4: 'No paid advantages. Skins change how you look, nothing else.',
  pgFairRulesTitle: 'Rules for players',
  pgFairRule1: 'One account per person, 18 or over.',
  pgFairRule2: 'No teaming up, and no passing value between accounts.',
  pgFairRule3: 'No exploiting bugs. If you find one, please tell us.',
  pgFairRule4: 'Userscripts and zoom mods are allowed. They can’t change what the server allows.',
  pgFairRule5:
    'We may review unusual play. Breaking these rules can forfeit the value involved and close the account.',
  pgFairProofTitle: 'Check our reserves',
  pgFairProofLead:
    'This shows we hold enough SOL to pay what we owe players right now. It doesn’t prove anything about the game itself; that’s what the rules above are for.',
  pgFairRatio: 'Reserves ratio',
  pgFairRatioNote: 'What we hold ÷ what we owe players. 1.00 or more means everyone can be paid.',
  pgFairHeld: 'We hold',
  pgFairOwed: 'We owe players',
  pgFairWallet: 'Hot wallet (public)',
  pgFairPayouts: 'Recent payouts',
  pgFairNoPayouts: 'No payouts yet.',
  pgFairUnavailable: 'Reserves aren’t available right now.',

  // ---- /status
  pgStatusTitle: 'Status',
  pgStatusOk: 'Everything is working.',
  pgStatusSome: 'Some things are slow or paused.',
  pgStatusDown: 'Part of the service is down.',
  pgStatusChecked: 'Checked {when}. This page refreshes every 30 seconds.',
  pgComp_game: 'Game servers',
  pgComp_database: 'Accounts and balances',
  pgComp_price: 'SOL price feed',
  pgComp_deposits: 'Deposits',
  pgComp_withdrawals: 'Withdrawals',
  pgState_ok: 'Working',
  pgState_degraded: 'Slow or paused',
  pgState_down: 'Down',
  pgDetailPlayers: '{n} playing now',
  pgDetailQueued: '{n} on the way',
  pgDetailPrice:
    'Cash-outs and withdrawals pause while the price is out of date, so nobody gets an old rate.',
  pgStatusIncidents: 'Incidents in the last 30 days',
  pgStatusNoIncidents: 'No incidents in the last 30 days.',
  pgStatusResolved: 'Resolved {when}',
  pgStatusOngoing: 'Ongoing',
  pgSev_minor: 'Minor',
  pgSev_major: 'Major',
  pgSev_maintenance: 'Maintenance',
  pgStatusMoney:
    'Your balance is safe during an outage: it’s kept in our ledger, not in the game. If a fault cuts off your game, your stake is refunded with no fee.',
  pgStatusUnreachable:
    'We couldn’t reach the server. If this keeps happening, the site may be down and we’re on it.',
  pgStatusGameOnly:
    'Accounts and money are switched off on this server, so only the game is shown.',
  pgStatusNote:
    'This page runs on our own servers. If it doesn’t load at all, the whole site is down.',
} as const;
