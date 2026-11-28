/**
 * Phase 4 acceptance on real Solana devnet:
 *   sign up -> get a deposit address -> send devnet SOL from a funded payer ->
 *   report the signature the way Helius would -> wait for the finalized credit.
 * Repeats N times (default 3) and checks every credit equals
 * floor(lamports * price) and that a replayed webhook never double-credits.
 *
 *   pnpm devnet:deposit [--count 3] [--lamports 20000000] [--server http://localhost:8080]
 *
 * Needs a funded devnet payer at ./data/devnet-payer.json. If it is missing it
 * is created and an airdrop is requested; if the faucet is rate-limited, fund
 * the printed address at https://faucet.solana.com and run again.
 * Reads HELIUS_WEBHOOK_SECRET from apps/server/.env (simulates the provider call).
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from '@solana/web3.js';

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2)
  args.set(process.argv[i]!.replace(/^--/, ''), process.argv[i + 1] ?? '');
const SERVER = args.get('server') ?? 'http://localhost:8080';
const COUNT = Number(args.get('count') ?? 3);
const LAMPORTS = BigInt(args.get('lamports') ?? '20000000'); // 0.02 SOL
const RPC = args.get('rpc') ?? 'https://api.devnet.solana.com';
const PAYER_PATH = './data/devnet-payer.json';

function envVar(name: string): string {
  const txt = readFileSync('apps/server/.env', 'utf8');
  const m = new RegExp(`^${name}=(.*)$`, 'm').exec(txt);
  if (!m?.[1]) throw new Error(`${name} missing from apps/server/.env`);
  return m[1].trim();
}

async function main(): Promise<void> {
  const conn = new Connection(RPC, 'confirmed');
  mkdirSync('./data', { recursive: true });
  let payer: Keypair;
  if (existsSync(PAYER_PATH)) {
    payer = Keypair.fromSecretKey(
      Uint8Array.from(JSON.parse(readFileSync(PAYER_PATH, 'utf8')) as number[]),
    );
  } else {
    payer = Keypair.generate();
    writeFileSync(PAYER_PATH, JSON.stringify(Array.from(payer.secretKey)), { mode: 0o600 });
  }
  const need = BigInt(COUNT) * (LAMPORTS + 10_000n);
  let bal = BigInt(await conn.getBalance(payer.publicKey));
  console.log(`payer ${payer.publicKey.toBase58()} balance ${Number(bal) / LAMPORTS_PER_SOL} SOL`);
  if (bal < need) {
    console.log('requesting devnet airdrop of 1 SOL...');
    try {
      const sig = await conn.requestAirdrop(payer.publicKey, LAMPORTS_PER_SOL);
      await conn.confirmTransaction(sig, 'confirmed');
      bal = BigInt(await conn.getBalance(payer.publicKey));
    } catch (err) {
      console.error(`airdrop failed (${(err as Error).message.slice(0, 120)}).`);
      console.error(
        `Fund ${payer.publicKey.toBase58()} with devnet SOL at https://faucet.solana.com, then rerun.`,
      );
      process.exit(2);
    }
  }

  const secret = envVar('HELIUS_WEBHOOK_SECRET');
  const priceMicro = BigInt(envVar('PRICE_FIXED_MICRO_USD'));
  const origin = new URL(SERVER).origin;
  const post = (path: string, body: unknown, cookie?: string) =>
    fetch(`${SERVER}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin, ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    });

  // 1. Sign up.
  const terms = (await (await fetch(`${SERVER}/api/terms`)).json()) as {
    version: number;
    hash: string;
  };
  const email = `devnet-${Date.now()}@example.test`;
  const su = await post('/api/auth/signup', {
    email,
    password: 'devnet acceptance pw',
    displayName: `Devnet${String(Date.now()).slice(-6)}`,
    ageConfirmed: true,
    termsAccepted: true,
    termsVersion: terms.version,
    termsHash: terms.hash,
  });
  if (!su.ok) throw new Error(`signup failed: ${await su.text()}`);
  const cookie = (su.headers.get('set-cookie') ?? '').split(';')[0] as string;
  const dep = (await (
    await fetch(`${SERVER}/api/wallet/deposit`, { headers: { cookie } })
  ).json()) as { address: string };
  console.log(`account ${email}, deposit address ${dep.address}`);

  let expected = 0n;
  for (let i = 1; i <= COUNT; i++) {
    // 2. Send devnet SOL.
    const tx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: new PublicKey(dep.address),
        lamports: LAMPORTS,
      }),
    );
    const sig = await sendAndConfirmTransaction(conn, tx, [payer], { commitment: 'confirmed' });
    // 3. Report it like Helius would (twice: the second must be a no-op).
    for (let k = 0; k < 2; k++) {
      const h = await fetch(`${SERVER}/webhooks/helius`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: secret },
        body: JSON.stringify([{ signature: sig }]),
      });
      if (!h.ok) throw new Error(`webhook rejected: ${h.status}`);
    }
    // 4. Wait for the finalized credit (finalization takes ~15-30s on devnet).
    expected += (LAMPORTS * priceMicro) / 10_000_000_000_000n;
    const t0 = Date.now();
    let cents = 0n;
    while (Date.now() - t0 < 120_000) {
      const me = (await (await fetch(`${SERVER}/api/me`, { headers: { cookie } })).json()) as {
        balanceCents: string;
      };
      cents = BigInt(me.balanceCents);
      if (cents >= expected) break;
      await new Promise((r) => setTimeout(r, 2000));
    }
    const ok = cents === expected;
    console.log(
      `cycle ${i}: sig ${sig.slice(0, 12)}… credited in ${((Date.now() - t0) / 1000).toFixed(1)}s, balance ${cents} cents (expected ${expected}) ${ok ? 'OK' : 'MISMATCH'}`,
    );
    if (!ok) process.exit(1);
  }
  // Replays must never double-credit, even after more time passes.
  await new Promise((r) => setTimeout(r, 8000));
  const me = (await (await fetch(`${SERVER}/api/me`, { headers: { cookie } })).json()) as {
    balanceCents: string;
  };
  if (BigInt(me.balanceCents) !== expected) {
    console.log(`FAIL: balance drifted to ${me.balanceCents}`);
    process.exit(1);
  }
  const reserves = (await (await fetch(`${SERVER}/api/reserves`)).json()) as {
    ratioBps: string | null;
  };
  console.log(
    `PASS: ${COUNT} devnet deposits credited exactly once at finalized. Reserves ratio ${reserves.ratioBps} bps.`,
  );
}

void main();
