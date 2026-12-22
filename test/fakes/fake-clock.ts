/** Time source of the fakes, in epoch ms. */
export type Clock = () => number;

/**
 * Manual clock for TTLs in unit tests: time only moves on `advance`.
 * Pass `clock.now` to `FakeCacheGateway` / `FakeDistributedLock`.
 */
export class ManualClock {
  private current: number;

  constructor(startMs = Date.UTC(2026, 0, 1)) {
    this.current = startMs;
  }

  readonly now: Clock = () => this.current;

  advance(ms: number): void {
    this.current += ms;
  }
}
