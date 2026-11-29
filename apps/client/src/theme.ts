/**
 * Canvas colours for the Electric violet theme. Mirrors src/styles/tokens.css,
 * which canvas drawing cannot read cheaply every frame. Change both together.
 */
export const THEME = {
  bg0: '#0a0814',
  grid: 'rgba(167, 139, 250, 0.06)',
  outsideWall: 'rgba(10, 8, 20, 0.72)',
  wall: '#ff4d6a',
  wallGlow: '#ff4d6a',
  wallCore: '#ffd0d8',
  gold: '#f5c542',
  goldDeep: '#c9971f',
  goldHalo: 'rgba(245, 197, 66, 0.16)',
  shine: 'rgba(255, 255, 255, 0.7)',
  eyeWhite: '#ffffff',
  pupil: '#120d24',
  vignette: 'rgba(4, 2, 12, 0.6)',
  text: 'rgba(243, 240, 255, 0.85)',
  minimapBg: 'rgba(13, 10, 30, 0.85)',
  minimapFrame: 'rgba(167, 139, 250, 0.55)',
  minimapDot: 'rgba(243, 240, 255, 0.75)',
  violet: '#8b5cf6',
} as const;
