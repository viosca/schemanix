import { VFSError } from "./index.js";

export interface TokenBucketOptions {
  requestsPerSecond: number;
  burstCapacity?: number;
  maxConcurrent?: number;
  now?: () => number;
}

interface QueuedWaiter {
  signal?: AbortSignal;
  cleanup: () => void;
  resolve: () => void;
  reject: (err: unknown) => void;
}

/**
 * Concurrency-limited token-bucket rate limiter with FIFO fairness and AbortSignal support.
 */
export class TokenBucketLimiter {
  readonly requestsPerSecond: number;
  readonly burstCapacity: number;
  readonly maxConcurrent: number;
  private readonly now: () => number;
  private readonly queue: QueuedWaiter[] = [];

  private tokens: number;
  private lastRefillMs: number;
  private activeCount = 0;
  private timerId: ReturnType<typeof setTimeout> | undefined;

  constructor(options: TokenBucketOptions) {
    if (!Number.isFinite(options.requestsPerSecond) || options.requestsPerSecond <= 0) {
      throw new RangeError("TokenBucketLimiter requestsPerSecond must be a finite positive number.");
    }
    this.requestsPerSecond = options.requestsPerSecond;
    this.burstCapacity = Math.max(1, options.burstCapacity ?? options.requestsPerSecond);
    this.maxConcurrent =
      options.maxConcurrent !== undefined
        ? Math.max(1, Math.floor(options.maxConcurrent))
        : Infinity;
    this.now = options.now ?? (() => Date.now());
    this.tokens = this.burstCapacity;
    this.lastRefillMs = this.now();
  }

  get activeRequests(): number {
    return this.activeCount;
  }

  get pendingCount(): number {
    return this.queue.length;
  }

  get availableTokens(): number {
    this.refill();
    return this.tokens;
  }

  private refill(): void {
    const current = this.now();
    const elapsedMs = Math.max(0, current - this.lastRefillMs);
    if (elapsedMs > 0) {
      this.tokens = Math.min(
        this.burstCapacity,
        this.tokens + (elapsedMs / 1000) * this.requestsPerSecond
      );
      this.lastRefillMs = current;
    }
  }

  private pump(): void {
    if (this.timerId !== undefined) {
      clearTimeout(this.timerId);
      this.timerId = undefined;
    }

    while (this.queue.length > 0 && this.activeCount < this.maxConcurrent) {
      const next = this.queue[0];
      if (next.signal?.aborted) {
        this.queue.shift();
        next.reject(VFSError.eintr("", "EINTR: operation aborted"));
        continue;
      }

      this.refill();
      if (this.tokens >= 1) {
        this.queue.shift();
        this.tokens -= 1;
        this.activeCount += 1;
        next.resolve();
        continue;
      }

      const missingTokens = 1 - this.tokens;
      const waitMs = Math.max(1, Math.ceil((missingTokens / this.requestsPerSecond) * 1000));
      this.timerId = setTimeout(() => {
        this.timerId = undefined;
        this.pump();
      }, waitMs);
      break;
    }
  }

  private acquireSlot(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      return Promise.reject(VFSError.eintr("", "EINTR: operation aborted"));
    }

    return new Promise<void>((resolve, reject) => {
      let onAbort: (() => void) | undefined;

      const cleanup = (): void => {
        if (signal && onAbort) {
          signal.removeEventListener("abort", onAbort);
          onAbort = undefined;
        }
      };

      const waiter: QueuedWaiter = {
        signal,
        cleanup,
        resolve: () => {
          cleanup();
          resolve();
        },
        reject: (err: unknown) => {
          cleanup();
          reject(err);
        }
      };

      if (signal) {
        onAbort = () => {
          const idx = this.queue.indexOf(waiter);
          if (idx !== -1) {
            this.queue.splice(idx, 1);
          }
          waiter.reject(VFSError.eintr("", "EINTR: operation aborted"));
          this.pump();
        };
        signal.addEventListener("abort", onAbort, { once: true });
      }

      this.queue.push(waiter);
      this.pump();
    });
  }

  async schedule<T>(fn: () => Promise<T> | T, signal?: AbortSignal): Promise<T> {
    await this.acquireSlot(signal);
    try {
      if (signal?.aborted) {
        throw VFSError.eintr("", "EINTR: operation aborted");
      }
      return await fn();
    } finally {
      this.activeCount = Math.max(0, this.activeCount - 1);
      this.pump();
    }
  }
}
