/**
 * Site-held keys. Every deposit address and the hot wallet are derived from a
 * single 32-byte master secret:
 *     seed = HMAC-SHA256(master, "<purpose>:<index>")  ->  ed25519 keypair
 *
 * FileKeyStore keeps the master secret encrypted on disk (scrypt + AES-256-GCM)
 * and decrypts it with KEYSTORE_PASSPHRASE. Production swaps in a KMS-backed
 * implementation of the same interface; nothing else changes.
 *
 * The cold wallet is NOT derived here: only its public address is configured.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { Keypair } from '@solana/web3.js';

export interface KeyStore {
  depositKeypair(index: number): Keypair;
  hotKeypair(): Keypair;
}

interface KeystoreFile {
  v: 1;
  kdf: 'scrypt';
  salt: string;
  iv: string;
  tag: string;
  ct: string;
}

const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function kdf(passphrase: string, salt: Buffer): Buffer {
  return scryptSync(passphrase, salt, 32, SCRYPT);
}

export class DerivedKeyStore implements KeyStore {
  constructor(private readonly master: Buffer) {
    if (master.length !== 32) throw new Error('master secret must be 32 bytes');
  }

  private derive(label: string): Keypair {
    const seed = createHmac('sha256', this.master).update(label).digest();
    return Keypair.fromSeed(seed);
  }

  depositKeypair(index: number): Keypair {
    if (!Number.isInteger(index) || index < 1)
      throw new RangeError('deposit index must be a positive integer');
    return this.derive(`deposit:${index}`);
  }

  hotKeypair(): Keypair {
    return this.derive('hot:0');
  }
}

/** Create a new encrypted keystore file. Refuses to overwrite an existing one. */
export function initKeystoreFile(path: string, passphrase: string): void {
  if (existsSync(path))
    throw new Error(`keystore already exists at ${path}; refusing to overwrite`);
  const master = randomBytes(32);
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', kdf(passphrase, salt), iv);
  const ct = Buffer.concat([cipher.update(master), cipher.final()]);
  const file: KeystoreFile = {
    v: 1,
    kdf: 'scrypt',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ct: ct.toString('base64'),
  };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(file, null, 2), { mode: 0o600 });
  master.fill(0);
}

export function loadKeystoreFile(path: string, passphrase: string): DerivedKeyStore {
  const f = JSON.parse(readFileSync(path, 'utf8')) as KeystoreFile;
  if (f.v !== 1 || f.kdf !== 'scrypt') throw new Error('unsupported keystore format');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    kdf(passphrase, Buffer.from(f.salt, 'base64')),
    Buffer.from(f.iv, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(f.tag, 'base64'));
  const master = Buffer.concat([decipher.update(Buffer.from(f.ct, 'base64')), decipher.final()]);
  return new DerivedKeyStore(master);
}
