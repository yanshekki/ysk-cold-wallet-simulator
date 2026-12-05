import type { BackupKind, Bip39Language } from '@cws/contracts';
import { icarusRootFromEntropy } from '@cws/protocol-ledger';
import { masterFingerprintHex, passphraseBytes, seedFingerprint, toBip32Seed, wipeBytes } from '@cws/sdk';

export class SecretSession {
  private entropy: Uint8Array | null = null;
  private seed: Uint8Array | null = null;
  private icarusRoot: Uint8Array | null = null;
  private backup: BackupKind = 'bip39';
  private wordlist: Bip39Language = 'en';
  passphraseApplied = false;

  get hasSecret(): boolean {
    return this.entropy !== null && this.seed !== null;
  }

  get fingerprint(): string | null {
    return this.seed ? seedFingerprint(this.seed) : null;
  }

  get xfp(): string | null {
    return this.seed ? masterFingerprintHex(this.seed) : null;
  }

  copySeed(): Uint8Array | undefined {
    return this.seed ? this.seed.slice() : undefined;
  }

  copyIcarusRoot(): Uint8Array | undefined {
    return this.icarusRoot ? this.icarusRoot.slice() : undefined;
  }

  load(entropy: Uint8Array, backup: BackupKind = 'bip39', wordlist: Bip39Language = 'en'): void {
    this.wipe();
    this.backup = backup;
    this.wordlist = wordlist;
    this.entropy = entropy.slice();
    this.materialize(new Uint8Array());
    this.passphraseApplied = false;
  }

  applyPassphrase(bytes: Uint8Array): void {
    if (!this.entropy) {
      throw new Error('secret session is empty');
    }
    const applied = bytes.length > 0;
    try {
      this.materialize(bytes);
    } finally {
      wipeBytes(bytes);
    }
    this.passphraseApplied = applied;
  }

  applyPassphraseText(value: string): void {
    this.applyPassphrase(passphraseBytes(value));
  }

  clearPassphrase(): void {
    if (!this.entropy) {
      return;
    }
    this.materialize(new Uint8Array());
    this.passphraseApplied = false;
  }

  wipe(): void {
    wipeBytes(this.entropy, this.seed, this.icarusRoot);
    this.entropy = null;
    this.seed = null;
    this.icarusRoot = null;
    this.passphraseApplied = false;
    this.backup = 'bip39';
    this.wordlist = 'en';
  }

  private materialize(pass: Uint8Array): void {
    if (!this.entropy) {
      throw new Error('secret session is empty');
    }
    wipeBytes(this.seed, this.icarusRoot);
    this.seed = toBip32Seed(this.entropy, this.backup, pass, this.wordlist);
    if (this.backup === 'bip39') {
      const passphrase = pass.length > 0 ? new TextDecoder().decode(pass) : '';
      this.icarusRoot = icarusRootFromEntropy(this.entropy, passphrase);
    } else {
      this.icarusRoot = null;
    }
  }
}
