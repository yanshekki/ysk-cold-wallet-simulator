/** One confirm covers the first public read plus this many later reads. */
export const PUBLIC_READ_BATCH = 16;
/** Later reads in the batch must arrive before this window ends. */
export const PUBLIC_READ_BATCH_MS = 60_000;

export type PublicReadScope = {
  brand: string;
  pathPrefix: string;
};

/**
 * Coin-type prefix so an Ethereum address confirm cannot cover a Bitcoin
 * account xpub. `m/44'/60'/0'/0/0` and `m/44'/60'/1'/0/0` share `44'/60'`.
 */
export function publicReadPathPrefix(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) {
    return '';
  }
  const parts = trimmed.replace(/^m\//i, '').split('/').filter(Boolean);
  if (parts.length >= 2) {
    return parts.slice(0, 2).join('/');
  }
  return trimmed;
}

export function publicReadScopeOf(brand: string | undefined, path: string): PublicReadScope {
  return {
    brand: brand ?? '',
    pathPrefix: publicReadPathPrefix(path),
  };
}

function sameScope(left: PublicReadScope | null, right: PublicReadScope | undefined): boolean {
  if (!left) {
    return !right;
  }
  if (!right) {
    return false;
  }
  return left.brand === right.brand && left.pathPrefix === right.pathPrefix;
}

/**
 * Hot-wallet list policy. The first receive-address read opens a sheet.
 * Later same-chain address reads in the window do not. xpub and signatures
 * never use this batch.
 */
export class PublicReadBatch {
  private remaining = 0;
  private until = 0;
  private scope: PublicReadScope | null = null;

  constructor(private readonly now: () => number = () => Date.now()) {}

  take(scope?: PublicReadScope): boolean {
    if (this.remaining <= 0 || this.now() > this.until) {
      this.remaining = 0;
      this.scope = null;
      return false;
    }
    if (!sameScope(this.scope, scope)) {
      return false;
    }
    this.remaining -= 1;
    return true;
  }

  grant(
    count = PUBLIC_READ_BATCH,
    windowMs = PUBLIC_READ_BATCH_MS,
    scope?: PublicReadScope,
  ): void {
    this.remaining = Math.max(0, count - 1);
    this.until = this.now() + windowMs;
    this.scope = scope ?? null;
  }

  reset(): void {
    this.remaining = 0;
    this.until = 0;
    this.scope = null;
  }
}
