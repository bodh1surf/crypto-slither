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
  how5: 'Cash out to keep it: a 3-second countdown, and you must survive it. Cashouts carry a 10% fee on the whole amount, stake included.',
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
} as const;

export type CopyKey = keyof typeof en;
