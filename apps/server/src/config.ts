/**
 * All configuration comes from environment variables, validated at boot.
 * No secrets live in the repo; see .env.example for the full list.
 */
import { z } from 'zod';
import { isPlaceholderSender, isResendTestSender } from './mail/sender.js';

const COMPANY_NAME_UNSET_DEFAULT = 'Company name not configured';
const COMPANY_ADDRESS_UNSET_DEFAULT = 'Registered address not configured';

const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  /** Game socket transport: uWebSockets.js on GAME_PORT (production) or `ws` on PORT/ws only. */
  GAME_TRANSPORT: z.enum(['uws', 'ws']).default('uws'),
  GAME_PORT: z.coerce.number().int().min(0).max(65535).default(8081),
  /** Allowed browser origins for the WebSocket, comma separated. Empty = any (dev only). */
  CORS_ORIGINS: z.string().default(''),

  /** Master seed for the arena PRNG. Unset = derived from boot time and logged. */
  ARENA_SEED: z.coerce.number().int().min(0).max(0xffffffff).optional(),

  REPLAY_DIR: z.string().default('./data/replays'),
  REPLAY_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),

  // Rate limits (safety controls, on by default)
  RL_WS_CONNECT_PER_MIN: z.coerce.number().int().min(1).default(20),
  RL_HTTP_PER_MIN: z.coerce.number().int().min(1).default(300),

  RL_DEPOSIT_ADDR_PER_MIN: z.coerce.number().int().min(1).default(5),
  RL_AUTH_PER_MIN: z.coerce.number().int().min(1).default(10),
  RL_WITHDRAW_PER_MIN: z.coerce.number().int().min(1).default(3),

  // ---- Storage. Without DATABASE_URL the server runs guest play only (no money). ----
  DATABASE_URL: z.string().url().optional(),
  REDIS_URL: z.string().url().optional(),
  MIGRATE_ON_BOOT: bool.default(true),

  // ---- Accounts ----
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
  /** Secure cookies; defaults on outside development. */
  COOKIE_SECURE: bool.optional(),
  TERMS_DIR: z.string().default('./terms'),

  // ---- Google sign-in (enabled when all three are set) ----
  GOOGLE_CLIENT_ID: z.string().optional(),
  /** Secret. */
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  /** Public origin the browser uses, e.g. https://play.example.com (for the OAuth redirect). */
  PUBLIC_BASE_URL: z.string().url().optional(),
  /** Secret (32+ chars). Signs short-lived OAuth cookies. Required for Google sign-in. */
  COOKIE_SECRET: z.string().min(32).optional(),
  /** Discord invite shown in the lobby. */
  DISCORD_URL: z.string().url().optional(),

  // ---- Solana ----
  SOLANA_CLUSTER: z.enum(['devnet', 'mainnet']).default('devnet'),
  SOLANA_RPC_URL: z.string().url().default('https://api.devnet.solana.com'),
  KEYSTORE_PATH: z.string().default('./data/keystore.json'),
  /** Secret. Decrypts the keystore file (KMS replaces this later). */
  KEYSTORE_PASSPHRASE: z.string().min(16).optional(),
  /** Secret. Shared secret Helius sends in the Authorization header. */
  HELIUS_WEBHOOK_SECRET: z.string().min(16).optional(),
  /** Secret. Used to add new deposit addresses to the Helius webhook. */
  HELIUS_API_KEY: z.string().optional(),
  HELIUS_WEBHOOK_ID: z.string().optional(),
  /** Deposits below this are rejected (must cover rent-exempt minimum + sweep fee). */
  MIN_DEPOSIT_LAMPORTS: z.coerce.bigint().default(10_000_000n),
  SWEEP_THRESHOLD_LAMPORTS: z.coerce.bigint().default(20_000_000n),
  SWEEP_INTERVAL_MS: z.coerce.number().int().min(1000).default(60_000),
  /** Hot wallet may hold at most this share of total liabilities (basis points). */
  HOT_WALLET_MAX_LIABILITY_BPS: z.coerce.bigint().default(2000n),
  /** Public address of the offline cold wallet. Excess hot funds are swept here. */
  COLD_WALLET_ADDRESS: z.string().optional(),
  /** Optional Discord/Slack-style webhook for operational alerts. */
  ALERT_WEBHOOK_URL: z.string().url().optional(),

  // ---- Withdrawals (safety controls, on by default) ----
  WITHDRAW_MIN_CENTS: z.coerce.bigint().default(100n),
  WITHDRAW_MAX_PER_DAY: z.coerce.number().int().min(1).default(5),
  WITHDRAW_MAX_CENTS_PER_DAY: z.coerce.bigint().default(100_000n),
  /** Require at least one paid game since the last deposit before withdrawing (anti cycling). */
  WITHDRAW_REQUIRE_PLAY_AFTER_DEPOSIT: bool.default(true),
  /** Withdraw only to saved addresses confirmed by email and past their hold; pause after a password or 2FA change. */
  WITHDRAW_SECURITY_HOLDS: bool.default(true),
  /** A new withdrawal address can be used this many hours after it is added. */
  WITHDRAW_ADDRESS_HOLD_HOURS: z.coerce.number().int().min(0).max(720).default(24),
  WITHDRAW_MAX_ADDRESSES: z.coerce.number().int().min(1).max(20).default(5),
  /** Withdrawals above this need two-factor sign-in turned on. With 2FA on, every withdrawal asks for a code. */
  WITHDRAW_2FA_ABOVE_CENTS: z.coerce.bigint().default(5000n),
  /** Withdrawals pause for this long after a password change or reset, or turning 2FA off. */
  SECURITY_FREEZE_HOURS: z.coerce.number().int().min(0).max(720).default(24),
  /** Secret: 64 hex characters (32 bytes). Seals 2FA secrets at rest. Required in production. */
  TOTP_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'must be 64 hex characters')
    .optional(),

  // ---- Email (verification, password reset, address confirmations, security alerts) ----
  /** log = write emails to the server log (development). resend or postmark send for real. */
  MAIL_PROVIDER: z.enum(['log', 'resend', 'postmark']).default('log'),
  /** Secret. The provider's API key or server token. */
  MAIL_API_KEY: z.string().optional(),
  /** "Name <address>" on your verified sending domain, e.g. Snake Arena <no-reply@mail.yourdomain.com>. */
  MAIL_FROM: z.string().default('Snake Arena <no-reply@example.com>'),
  /** Optional: where replies to account emails go (a monitored support inbox). */
  MAIL_REPLY_TO: z.string().trim().email().optional(),
  MONEY_JOURNAL_DIR: z.string().default('./data/journal'),
  ARENA_STATE_DIR: z.string().default('./data/arena-state'),

  // ---- Owner payouts (FLAG_OWNER_DRAWS) ----
  /** Public address that receives house revenue (rake, expired gold, cosmetics). */
  OWNER_PAYOUT_ADDRESS: z.string().optional(),
  OWNER_DRAW_INTERVAL_MS: z.coerce.number().int().min(60_000).default(86_400_000),
  OWNER_DRAW_MIN_CENTS: z.coerce.bigint().default(1000n),
  /** Reserves must stay at least this share of liabilities after a payout (10500 = 1.05). */
  OWNER_DRAW_RESERVE_BPS: z.coerce.bigint().min(10000n).default(10500n),

  // ---- Price ----
  PRICE_SOURCE: z.enum(['hermes', 'fixed']).default('hermes'),
  PYTH_HERMES_URL: z.string().url().default('https://hermes.pyth.network'),
  PYTH_API_KEY: z.string().optional(),
  /** Pyth SOL/USD feed id. */
  PYTH_SOL_USD_FEED: z
    .string()
    .default('0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d'),
  /** Dev/test only: fixed price in micro-USD per SOL when PRICE_SOURCE=fixed. */
  PRICE_FIXED_MICRO_USD: z.coerce.bigint().default(150_000_000n),
  PRICE_MAX_AGE_MS: z.coerce.number().int().min(1000).default(60_000),
  PRICE_POLL_MS: z.coerce.number().int().min(1000).default(5_000),

  // ---- Trust surface ----
  COMPANY_NAME: z.string().default(COMPANY_NAME_UNSET_DEFAULT),
  COMPANY_ADDRESS: z.string().default(COMPANY_ADDRESS_UNSET_DEFAULT),

  /** Grace period for graceful shutdown before forced exit. */
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1000).default(15000),

  // Feature flags: anything not launched defaults OFF.
  FLAG_MAINNET: bool.default(false),
  FLAG_TIER_10: bool.default(false),
  FLAG_TIER_100: bool.default(false),
  FLAG_STABLECOINS: bool.default(false),
  FLAG_MEMBERSHIP: bool.default(false),
  FLAG_PRIVATE_LOBBIES: bool.default(false),
  FLAG_TOURNAMENTS: bool.default(false),
  FLAG_PRACTICE_ARENA: bool.default(true), // launched (parity with competitor)
  FLAG_RESPONSIBLE_LIMITS: bool.default(false),
  FLAG_BATTLE_ROYALE: bool.default(false),
  FLAG_OWNER_DRAWS: bool.default(false),
  PRACTICE_MAX_SESSIONS: z.coerce.number().int().min(0).default(20),
  PRACTICE_BOTS: z.coerce.number().int().min(1).max(60).default(15),
  /** 0..1. Tune until practice and paid cashout rates are within 10 percentage points. */
  PRACTICE_BOT_SKILL: z.coerce.number().min(0).max(1).default(0.6),
});

export type Config = z.infer<typeof schema>;

/** Cross-field rules that zod field validators cannot express. */
export const COMPANY_NAME_UNSET = COMPANY_NAME_UNSET_DEFAULT;
export const COMPANY_ADDRESS_UNSET = COMPANY_ADDRESS_UNSET_DEFAULT;

function crossCheck(c: Config): string[] {
  const errs: string[] = [];
  // Real-money play requires a named operator and address in the footer and Terms.
  if (
    c.FLAG_MAINNET &&
    (c.COMPANY_NAME === COMPANY_NAME_UNSET || c.COMPANY_ADDRESS === COMPANY_ADDRESS_UNSET)
  ) {
    errs.push('FLAG_MAINNET requires COMPANY_NAME and COMPANY_ADDRESS');
  }
  if (c.FLAG_OWNER_DRAWS && !c.OWNER_PAYOUT_ADDRESS) {
    errs.push('FLAG_OWNER_DRAWS requires OWNER_PAYOUT_ADDRESS');
  }
  if (c.SOLANA_CLUSTER === 'mainnet' && !c.FLAG_MAINNET)
    errs.push('SOLANA_CLUSTER=mainnet requires FLAG_MAINNET=true');
  if (c.FLAG_MAINNET && c.PRICE_SOURCE === 'fixed')
    errs.push('PRICE_SOURCE=fixed is not allowed on mainnet');
  if (c.NODE_ENV === 'production' && c.CORS_ORIGINS === '')
    errs.push('CORS_ORIGINS must be set in production');
  if (c.NODE_ENV === 'production' && !c.TOTP_KEY) errs.push('TOTP_KEY must be set in production');
  if (c.MAIL_PROVIDER !== 'log' && !c.MAIL_API_KEY)
    errs.push(`MAIL_PROVIDER=${c.MAIL_PROVIDER} requires MAIL_API_KEY`);
  // The placeholder sender would be refused by the provider ("domain is not verified").
  if (c.MAIL_PROVIDER !== 'log' && isPlaceholderSender(c.MAIL_FROM))
    errs.push('MAIL_FROM must be an address on your verified sending domain');
  // Resend's test sender only reaches the Resend account owner, never players.
  if (c.FLAG_MAINNET && isResendTestSender(c.MAIL_FROM))
    errs.push('FLAG_MAINNET needs MAIL_FROM on your own verified domain, not resend.dev');
  // Real money needs real email: verification, resets and address confirmations.
  if (c.FLAG_MAINNET && (c.MAIL_PROVIDER === 'log' || !c.PUBLIC_BASE_URL))
    errs.push('FLAG_MAINNET requires a real MAIL_PROVIDER and PUBLIC_BASE_URL');
  return errs;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // An empty value (e.g. `KEY=` copied from .env.example) means "not set".
  const cleaned = Object.fromEntries(
    Object.entries(env).filter(([, v]) => v !== undefined && v !== ''),
  );
  const parsed = schema.safeParse(cleaned);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  const errs = crossCheck(parsed.data);
  if (errs.length > 0) throw new Error(`Invalid configuration: ${errs.join('; ')}`);
  return parsed.data;
}
