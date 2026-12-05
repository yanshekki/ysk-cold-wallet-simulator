export class PacketQueue {
  private readonly waiters: Array<{
    resolve: (packet: Uint8Array) => void;
    abort: () => void;
  }> = [];
  private readonly queued: Uint8Array[] = [];

  push(packet: Uint8Array): void {
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter.resolve(packet);
    } else {
      this.queued.push(packet);
    }
  }

  reset(): void {
    const pending = this.waiters.splice(0, this.waiters.length);
    this.queued.length = 0;
    for (const waiter of pending) {
      waiter.abort();
    }
  }

  next(timeout: number): Promise<Uint8Array> {
    const queued = this.queued.shift();
    if (queued) {
      return Promise.resolve(queued);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.waiters.indexOf(entry);
        if (index >= 0) {
          this.waiters.splice(index, 1);
        }
        reject(new Error('BLE timeout waiting for notify'));
      }, Math.max(1, timeout));
      const entry = {
        resolve: (packet: Uint8Array) => {
          clearTimeout(timer);
          resolve(packet);
        },
        abort: () => {
          clearTimeout(timer);
          reject(new Error('BLE packet queue reset'));
        },
      };
      this.waiters.push(entry);
    });
  }
}
