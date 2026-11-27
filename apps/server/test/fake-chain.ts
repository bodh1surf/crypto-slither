import { randomBytes } from 'node:crypto';
import type { Keypair } from '@solana/web3.js';
import bs58 from 'bs58';
import type {
  Chain,
  FinalizedTx,
  SigStatus,
  SignedTransfer,
  TxLookup,
} from '../src/solana/chain.js';

interface Pending {
  from: string;
  to: string;
  lamports: bigint;
  lastValid: bigint;
}

/**
 * Deterministic in-memory Solana. `mode` controls what happens to broadcast
 * transfers: 'land' finalizes immediately, 'drop' loses them, 'fail' lands
 * with an on-chain error.
 */
export class FakeChain implements Chain {
  balances = new Map<string, bigint>();
  txs = new Map<string, { ok: boolean; tx: FinalizedTx }>();
  height = 1000n;
  mode: 'land' | 'drop' | 'fail' = 'land';
  readonly signed = new Map<string, Pending>();
  readonly sent: string[] = [];
  readonly landed: string[] = [];
  fee = 5000n;
  /** Solana's rent-exempt minimum for a 0-byte account. */
  rentMin = 890_880n;
  /** Signatures per address, newest last (for recentSignatures). */
  readonly history = new Map<string, string[]>();

  private touch(address: string, signature: string): void {
    const h = this.history.get(address) ?? [];
    h.push(signature);
    this.history.set(address, h);
  }

  static sig(): string {
    return bs58.encode(randomBytes(64));
  }

  /** Simulate an incoming transfer that is already finalized on chain. */
  deposit(
    to: string,
    lamports: bigint,
    from = 'ExternalWallet1111111111111111111111111111',
  ): string {
    const s = FakeChain.sig();
    this.balances.set(to, (this.balances.get(to) ?? 0n) + lamports);
    this.touch(to, s);
    this.txs.set(s, {
      ok: true,
      tx: {
        slot: this.height,
        fee: this.fee,
        deltas: new Map([
          [to, lamports],
          [from, -(lamports + this.fee)],
        ]),
      },
    });
    return s;
  }

  getFinalizedTx(signature: string): Promise<TxLookup> {
    const t = this.txs.get(signature);
    if (!t) return Promise.resolve({ kind: 'not_found' });
    return Promise.resolve(
      t.ok
        ? { kind: 'finalized', tx: t.tx }
        : { kind: 'failed', error: 'InstructionError', fee: t.tx.fee },
    );
  }

  getBalance(address: string): Promise<bigint> {
    return Promise.resolve(this.balances.get(address) ?? 0n);
  }

  getBlockHeight(): Promise<bigint> {
    return Promise.resolve(this.height);
  }

  signTransfer(from: Keypair, to: string, lamports: bigint): Promise<SignedTransfer> {
    const signature = FakeChain.sig();
    const lastValid = this.height + 150n;
    this.signed.set(signature, { from: from.publicKey.toBase58(), to, lamports, lastValid });
    return Promise.resolve({
      signature,
      rawBase64: Buffer.from(signature).toString('base64'),
      lastValidBlockHeight: lastValid,
    });
  }

  sendRaw(rawBase64: string): Promise<void> {
    const signature = Buffer.from(rawBase64, 'base64').toString();
    this.sent.push(signature);
    const p = this.signed.get(signature);
    if (!p) return Promise.reject(new Error('unknown tx'));
    if (this.txs.has(signature)) return Promise.resolve(); // same bytes: already landed, no double spend
    if (this.height > p.lastValid) return Promise.reject(new Error('blockhash expired'));
    if (this.mode === 'drop') return Promise.resolve();
    const deltas = new Map<string, bigint>();
    if (this.mode === 'land') {
      const fromBal = this.balances.get(p.from) ?? 0n;
      if (fromBal < p.lamports + this.fee) return Promise.reject(new Error('insufficient funds'));
      this.balances.set(p.from, fromBal - p.lamports - this.fee);
      this.balances.set(p.to, (this.balances.get(p.to) ?? 0n) + p.lamports);
      deltas.set(p.from, -(p.lamports + this.fee));
      deltas.set(p.to, p.lamports);
    } else {
      // 'fail': lands with an on-chain error. Nothing moves, but the fee payer still pays.
      this.balances.set(p.from, (this.balances.get(p.from) ?? 0n) - this.fee);
      deltas.set(p.from, -this.fee);
    }
    this.txs.set(signature, {
      ok: this.mode === 'land',
      tx: { slot: this.height, fee: this.fee, deltas },
    });
    this.landed.push(signature);
    this.touch(p.from, signature);
    this.touch(p.to, signature);
    return Promise.resolve();
  }

  getSignatureStatus(signature: string): Promise<SigStatus> {
    const t = this.txs.get(signature);
    if (!t) return Promise.resolve({ kind: 'not_found' });
    return Promise.resolve(
      t.ok
        ? { kind: 'finalized', ok: true }
        : { kind: 'finalized', ok: false, error: 'InstructionError' },
    );
  }

  transferFee(): bigint {
    return this.fee;
  }

  rentExemptMinimum(): Promise<bigint> {
    return Promise.resolve(this.rentMin);
  }

  recentSignatures(address: string, limit: number): Promise<string[]> {
    return Promise.resolve([...(this.history.get(address) ?? [])].reverse().slice(0, limit));
  }
}
