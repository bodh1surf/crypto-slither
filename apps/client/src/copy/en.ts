/**
 * All UI strings. i18n is structured (keys + t()) but not implemented: only
 * English exists. Copy rule: skill framing; never claim to be regulated,
 * licensed or registered.
 */
export const en = {
  title: 'Snake Arena: skill-based, player versus player',
  tagline: 'Skill-based. Player versus player. No random draw.',
  namePlaceholder: 'Your name',
  play: 'Play',
  playAgain: 'Play again',
  connecting: 'Connecting…',
  disconnected: 'Disconnected. Reconnecting…',
  kickedNewSession: 'You opened the game somewhere else. This tab has been disconnected.',
  kickedShutdown: 'Server restarting. Your stake is refunded in full, no fee.',
  kickedProtocol: 'Connection closed by the server.',
  kickedRateLimited: 'Too many connection attempts. Wait a minute and try again.',
  diedBody: 'You ran into {killer}.',
  diedBodyUnknown: 'You ran into another snake.',
  diedWall: 'You hit the wall.',
  diedHeadOn: 'You lost a head-on to {killer}.',
  diedDisconnect: 'Your snake timed out while disconnected.',
  carried: 'You were carrying {value}.',
  controlsDesktop: 'Steer with the mouse. Click or Space to boost. Scroll to zoom.',
  landscape: 'Rotate your device to landscape.',

  // ---- Account ----
  signIn: 'Sign in',
  createAccount: 'Create account',
  signOut: 'Sign out',
  wallet: 'Wallet',
  email: 'Email',
  password: 'Password (10+ characters)',
  displayName: 'Display name',
  ageConfirm: 'I am 18 or over.',
  termsConfirm:
    'I accept the Terms, including the fee in section 5 and the jurisdiction confirmation in section 3.',
  viewTerms: 'Read the Terms',
  termsUpdated:
    'The Terms have been updated. Please review and accept them to keep playing for money.',
  accept: 'Accept',
  close: 'Close',
  balance: 'Balance {value}',
  haveAccount: 'Already have an account? Sign in',
  needAccount: 'New here? Create an account',

  // ---- Wallet ----
  depositTitle: 'Deposit SOL',
  depositNetwork: 'Send SOL on the Solana {cluster} network to your personal address:',
  depositMin: 'Minimum deposit {min}. Smaller amounts are not credited.',
  depositCredit:
    'Credited in US dollars once the network finalises the transfer (usually under a minute).',
  copy: 'Copy address',
  copied: 'Copied',
  openWallet: 'Open in wallet app',
  openPhantom: 'Phantom',
  openSolflare: 'Solflare',
  depositFeeLine:
    'A 10% fee applies to cashouts, stake included (capped at $2 at $1 and $5, $5 at $100). Break-even is stake ÷ 0.9.',
  depositHistory: 'Recent deposits',
  noDeposits: 'No deposits yet.',
  statusCredited: 'credited',
  statusPendingPrice: 'waiting for a fresh price',
  statusBelowMinimum: 'below minimum, not credited (contact support)',
  inAppTitle: 'Open in your browser first',
  inAppBody:
    'You are inside an app’s built-in browser. Wallets and deposits work best in Safari or Chrome. Copy the link and open it there.',
  copyLink: 'Copy link',

  // ---- How to play / FAQ ----
  howToPlay: 'How to play',
  faq: 'FAQ',
  how1: 'Steer with your mouse (or the joystick on mobile). Your snake never stops.',
  how2: 'Eat pellets to grow. Boost to go faster: it burns length, never money.',
  how3: 'Make other snakes run into you. When a snake dies, everything it carried drops as gold.',
  how4: 'Collect gold to raise the value shown above your snake.',
  how5: 'Hold Q (or the Cash out button) for 3 seconds to keep it, and survive until it completes. Cashouts carry a 10% fee on the whole amount, stake included.',
  faqLegitQ: 'Who runs this?',
  faqLegitA:
    'The operator named in the footer. Our hot wallet address and live reserves ratio are public.',
  faqOutageQ: 'What if your server fails mid-game?',
  faqOutageA: 'Your stake is refunded in full, with no fee.',
  faqModsQ: 'Are userscripts or zoom mods allowed?',
  faqModsA: 'Yes. Everything that decides a result is calculated on our server.',
  faqFeeQ: 'What does it cost?',
  faqFeeA:
    'We charge 10% of each cashout, including your stake, capped at $2 in the $1 and $5 arenas and $5 in the $100 arena. Gold left uncollected for 5 minutes goes to us. Minimum cashout is $0.50. Full detail is in Terms section 5.',

  // ---- Trust ----
  reserves: 'Reserves',
  reservesRatio: 'Reserves ratio {ratio}',
  hotWallet: 'Hot wallet',
  terms: 'Terms',
  practiceFooter: 'Devnet build: no real money.',
  payouts: 'Payouts',
  noPayouts: 'No payouts yet.',

  // ---- Cashout ----
  cashoutButton: 'Hold Q to cash out · you receive {net}',
  cashoutButtonPractice: 'Hold Q (practice) · would receive {net}',
  cashedOutPractice:
    'Practice cash out: you would have received {net}. Nothing is paid in practice.',
  cashoutCounting: 'Keep holding… {secs}s · stay alive',
  cashoutCooldown: 'Cash out (wait…)',
  cashoutMin: 'Cash out from $0.50',
  cashedOutMsg: 'Cashed out {gross}: fee {rake}, you received {net}.',
  cashedOutTitle: 'Cashed out',
  refundedTitle: 'Server problem: refunded',
  refundedMsg: 'Server problem: {value} credited to your balance, no fee.',
  cashoutReject_not_alive: 'You need a live snake to cash out.',
  cashoutReject_already: 'A cashout is already counting down.',
  cashoutReject_cooldown: 'Wait a moment before starting another cashout.',
  cashoutReject_below_minimum: 'The minimum cashout is $0.50.',
  cashoutReject_invalid_amount: 'That amount cannot be cashed out.',
  cashoutReject_unpaid_arena: 'This arena does not pay out.',
  entryReject_sign_in_required: 'Sign in and deposit to play this arena.',
  entryReject_insufficient_balance:
    'Your balance is below this lobby’s stake. Open Wallet to deposit.',
  entryReject_tier_unavailable: 'That lobby is not open yet (or finish your current game first).',
  tierSoon: 'soon',
  entryReject_terms_required: 'Please accept the current Terms to play.',
  entryReject_account_unavailable: 'This account cannot play right now.',
  entryReject_unavailable: 'Entry is unavailable right now. Please try again.',

  // ---- Practice ----
  practiceButton: 'Practice (free, bots)',
  leavePractice: 'Leave practice',
  minimapToggle: 'Show or hide the minimap',
  practiceBanner: 'Practice arena: bots only, nothing is paid.',
  depositCta: 'Play for real: deposit',
  boost: 'BOOST',

  // ---- Skins ----
  skins: 'Skins',
  skinsTitle: 'Skins (visual only)',
  skinsNote: 'Skins change colours only. They never change size, speed or value.',
  skinFree: 'Free',
  skinBuy: 'Buy {price}',
  skinEquip: 'Equip',
  skinEquipped: 'Equipped',
  skinErr_insufficient_balance: 'Your balance is too low for this skin.',
  skinErr_unknown_skin: 'That skin is not available.',
  skinErr_not_owned: 'You do not own that skin yet.',

  // ---- Leaderboard & levels ----
  leaderboard: 'Leaderboard',
  viewLeaderboard: 'View leaderboard',
  periodAll: 'All time',
  periodWeek: 'This week',
  players: '{n} players',
  playerOne: '1 player',
  levelShort: 'Lv.{level}',
  xpProgress: '{into} / {span} XP',
  noWinners: 'No winners yet. Be the first.',
  showOnBoard: 'Show my name and winnings on the leaderboard',
  boardNote: 'Winnings = cashed out after the fee, minus stakes.',

  // ---- Lobby parity ----
  continueGoogle: 'Continue with Google',
  orEmail: 'or use email',
  finishSignup: 'Finish creating your account',
  googleFailed: 'Google sign-in did not complete. Please try again.',
  editName: 'Change your display name',
  editNameFailed: 'That name cannot be used.',
  copyAddress: 'Copy address',
  refreshBalance: '⟳ Refresh',
  addFunds: 'Add funds',
  withdrawShort: 'Withdraw',
  discord: 'Discord',

  // ---- Settings ----
  controls: 'Controls',
  controlsAuto: 'Auto',
  controlsTouch: 'Touch',
  controlsMouse: 'Mouse',

  // ---- Withdraw ----
  withdrawTitle: 'Withdraw',
  withdrawAmount: 'Amount in dollars',
  withdrawAddress: 'Your Solana address',
  withdrawButton: 'Withdraw',
  withdrawNote:
    'Paid in SOL at the current price. The network fee (about 0.000005 SOL) is deducted from the amount sent. Minimum $1.00.',
  withdrawQueued: 'Withdrawal requested. It usually arrives within a minute.',
  withdrawHistory: 'Recent withdrawals',
  wd_invalid_address: 'That is not a valid Solana wallet address.',
  wd_own_address: 'You cannot withdraw to one of our addresses.',
  wd_below_minimum: 'The minimum withdrawal is $1.00.',
  wd_price_stale: 'Withdrawals are paused until we have a current SOL price. Try again shortly.',
  wd_insufficient_balance: 'That is more than your balance.',
  wd_daily_count_limit: 'Daily withdrawal limit reached. Try again tomorrow.',
  wd_daily_amount_limit: 'That would exceed the daily withdrawal amount limit.',
  wd_play_required: 'Play at least one game after a deposit before withdrawing.',
  wd_invalid_key: 'Something went wrong. Please try again.',
  wd_rate_limited: 'Too many requests. Wait a minute.',
  wd_invalid_amount: 'Enter an amount in dollars, for example 5.00.',
} as const;

export type CopyKey = keyof typeof en;
