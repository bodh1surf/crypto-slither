/**
 * The narrow slice of Solana the money code uses, behind an interface so
 * tests can run against a deterministic fake chain.
 */
import {
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  type Keypair,
  type TransactionSignature,
} from '@solana/web3.js';
import bs58 from 'bs58';

export interface FinalizedTx {
  slot: bigint;
  fee: bigint;
  /** Lamport change per account address (post - pre). */
  deltas: Map<string, bigint>;
}

export type TxLookup =
  | { kind: 'finalized'; tx: FinalizedTx }
  /** Landed with an on-chain error: no transfer happened, but the fee was still paid. */
  | { kind: 'failed'; error: string; fee: bigint }
  | { kind: 'not_found' };

export type SigStatus =
  { kind: 'finalized'; ok: boolean; error?: string } | { kind: 'pending' } | { kind: 'not_found' };

export interface SignedTransfer {
  signature: string;
  rawBase64: string;
  lastValidBlockHeight: bigint;
}

export interface Chain {
  /** Look a transaction up at finalized commitment only. */
  getFinalizedTx(signature: string): Promise<TxLookup>;
  getBalance(address: string): Promise<bigint>;
  getBlockHeight(): Promise<bigint>;
  /** Build and sign (do not send) a SOL transfer. The fee payer is `from`. */
  signTransfer(from: Keypair, to: string, lamports: bigint): Promise<SignedTransfer>;
  /** Broadcast exact signed bytes. Re-sending the same bytes is safe (same signature). */
  sendRaw(rawBase64: string): Promise<void>;
  getSignatureStatus(signature: string): Promise<SigStatus>;
  /** Network fee for a simple transfer, in lamports. */
  transferFee(): bigint;
  /** Lamports an account with no data must keep to stay rent-exempt (it may drop to 0, nothing between). */
  rentExemptMinimum(): Promise<bigint>;
  /** Most recent finalized signatures that touched an address (newest first). */
  recentSignatures(address: string, limit: number): Promise<string[]>;
}

export const BASE_FEE_LAMPORTS = 5000n;

export class RpcChain implements Chain {
  readonly conn: Connection;
  constructor(rpcUrl: string) {
    this.conn = new Connection(rpcUrl, { commitment: 'finalized' });
  }

  async getFinalizedTx(signature: string): Promise<TxLookup> {
    const tx = await this.conn.getTransaction(signature, {
      commitment: 'finalized',
      maxSupportedTransactionVersion: 0,
    });
    if (!tx || !tx.meta) return { kind: 'not_found' };
    if (tx.meta.err)
      return { kind: 'failed', error: JSON.stringify(tx.meta.err), fee: BigInt(tx.meta.fee) };
    const keys = tx.transaction.message.getAccountKeys({
      ...(tx.meta.loadedAddresses ? { accountKeysFromLookups: tx.meta.loadedAddresses } : {}),
    });
    const deltas = new Map<string, bigint>();
    for (let i = 0; i < keys.length; i++) {
      const k = keys.get(i);
      const pre = tx.meta.preBalances[i];
      const post = tx.meta.postBalances[i];
      if (!k || pre === undefined || post === undefined) continue;
      const d = BigInt(post) - BigInt(pre);
      if (d !== 0n) deltas.set(k.toBase58(), (deltas.get(k.toBase58()) ?? 0n) + d);
    }
    return { kind: 'finalized', tx: { slot: BigInt(tx.slot), fee: BigInt(tx.meta.fee), deltas } };
  }

  async getBalance(address: string): Promise<bigint> {
    return BigInt(await this.conn.getBalance(new PublicKey(address), 'finalized'));
  }

  async getBlockHeight(): Promise<bigint> {
    return BigInt(await this.conn.getBlockHeight('finalized'));
  }

  async signTransfer(from: Keypair, to: string, lamports: bigint): Promise<SignedTransfer> {
    const { blockhash, lastValidBlockHeight } = await this.conn.getLatestBlockhash('finalized');
    const tx = new Transaction({ feePayer: from.publicKey, blockhash, lastValidBlockHeight }).add(
      SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: new PublicKey(to), lamports }),
    );
    tx.sign(from);
    const sig = tx.signature;
    if (!sig) throw new Error('signing produced no signature');
    return {
      signature: bs58.encode(sig),
      rawBase64: tx.serialize().toString('base64'),
      lastValidBlockHeight: BigInt(lastValidBlockHeight),
    };
  }

  async sendRaw(rawBase64: string): Promise<void> {
    const sig: TransactionSignature = await this.conn.sendRawTransaction(
      Buffer.from(rawBase64, 'base64'),
      {
        skipPreflight: false,
        preflightCommitment: 'confirmed',
        maxRetries: 0,
      },
    );
    void sig;
  }

  async getSignatureStatus(signature: string): Promise<SigStatus> {
    const r = await this.conn.getSignatureStatuses([signature], { searchTransactionHistory: true });
    const s = r.value[0];
    if (!s) return { kind: 'not_found' };
    if (s.confirmationStatus !== 'finalized') return { kind: 'pending' };
    return s.err
      ? { kind: 'finalized', ok: false, error: JSON.stringify(s.err) }
      : { kind: 'finalized', ok: true };
  }

  transferFee(): bigint {
    return BASE_FEE_LAMPORTS;
  }

  private rentMin: bigint | null = null;
  async rentExemptMinimum(): Promise<bigint> {
    this.rentMin ??= BigInt(await this.conn.getMinimumBalanceForRentExemption(0));
    return this.rentMin;
  }

  async recentSignatures(address: string, limit: number): Promise<string[]> {
    const r = await this.conn.getSignaturesForAddress(
      new PublicKey(address),
      { limit },
      'finalized',
    );
    return r.map((x) => x.signature);
  }
}
