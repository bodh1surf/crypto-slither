/**
 * All configuration comes from environment variables, validated at boot.
 * No secrets live in the repo; see .env.example for the full list.
 */
import { z } from 'zod';

const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  /** Allowed browser origins for the WebSocket, comma separated. Empty = any (dev only). */
  CORS_ORIGINS: z.string().default(''),

  /** Master seed for the arena PRNG. Unset = derived from boot time and logged. */
  ARENA_SEED: z.coerce.number().int().min(0).max(0xffffffff).optional(),

  REPLAY_DIR: z.string().default('./data/replays'),
  REPLAY_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),

  // Rate limits (safety controls, on by default)
  RL_WS_CONNECT_PER_MIN: z.coerce.number().int().min(1).default(20),
  RL_HTTP_PER_MIN: z.coerce.number().int().min(1).default(300),

  /** Grace period for graceful shutdown before forced exit. */
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1000).default(15000),

  // Feature flags: anything not launched defaults OFF.
  FLAG_MAINNET: bool.default(false),
  FLAG_TIER_5: bool.default(false),
  FLAG_TIER_100: bool.default(false),
  FLAG_STABLECOINS: bool.default(false),
  FLAG_MEMBERSHIP: bool.default(false),
  FLAG_PRIVATE_LOBBIES: bool.default(false),
  FLAG_TOURNAMENTS: bool.default(false),
  FLAG_PRACTICE_ARENA: bool.default(false),
  FLAG_RESPONSIBLE_LIMITS: bool.default(false),
  FLAG_BATTLE_ROYALE: bool.default(false),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  return parsed.data;
}
