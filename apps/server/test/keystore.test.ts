import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { initKeystoreFile, loadKeystoreFile } from '../src/solana/keystore.js';

describe('keystore', () => {
  it('round-trips an encrypted master secret and derives stable keys', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ks-'));
    try {
      const path = join(dir, 'keystore.json');
      initKeystoreFile(path, 'a long test passphrase');
      const a = loadKeystoreFile(path, 'a long test passphrase');
      const b = loadKeystoreFile(path, 'a long test passphrase');
      expect(a.depositKeypair(1).publicKey.toBase58()).toBe(
        b.depositKeypair(1).publicKey.toBase58(),
      );
      expect(a.depositKeypair(1).publicKey.toBase58()).not.toBe(
        a.depositKeypair(2).publicKey.toBase58(),
      );
      expect(a.hotKeypair().publicKey.toBase58()).not.toBe(
        a.depositKeypair(1).publicKey.toBase58(),
      );
      expect(() => loadKeystoreFile(path, 'wrong passphrase!!')).toThrow();
      expect(() => initKeystoreFile(path, 'x'.repeat(20))).toThrow(/refusing to overwrite/);
      expect(() => a.depositKeypair(0)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
