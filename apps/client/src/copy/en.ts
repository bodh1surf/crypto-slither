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
} as const;

export type CopyKey = keyof typeof en;
