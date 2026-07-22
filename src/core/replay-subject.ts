/**
 * Multicast value holder that replays the most recent value to each new
 * subscriber — the RxJS `BehaviorSubject` shape, hand-rolled to avoid the dep
 * (the host never sees it, so pulling rxjs would just inflate the bundle).
 * Equivalent to the Flutter SDK's `ReplayBroadcast`.
 *
 * `subscribe` returns an unsubscribe function. A newly-added subscriber gets the
 * current value on a microtask (never synchronously from inside `subscribe`, so
 * callers can't be re-entered mid-call), then every subsequent `next`.
 */
export class ReplaySubject<T> {
  private lastValue: T | undefined;
  private primed = false;
  private readonly listeners = new Set<(value: T) => void>();

  get isPrimed(): boolean {
    return this.primed;
  }

  /** Current value, or undefined before the first `next`. */
  get current(): T | undefined {
    return this.lastValue;
  }

  subscribe(listener: (value: T) => void): () => void {
    this.listeners.add(listener);
    if (this.primed) {
      const value = this.lastValue as T;
      queueMicrotask(() => {
        if (this.listeners.has(listener)) listener(value);
      });
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  next(value: T): void {
    this.lastValue = value;
    this.primed = true;
    for (const listener of [...this.listeners]) {
      try {
        listener(value);
      } catch {
        // A throwing subscriber must not break fan-out to the others.
      }
    }
  }

  /** Drop all subscribers. The held value is retained for late re-subscribe. */
  clearListeners(): void {
    this.listeners.clear();
  }
}
