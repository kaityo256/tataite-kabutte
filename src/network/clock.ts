export interface ClockEstimate { offsetMs: number; rttMs: number }

/** offsetMs = 相手の単調時刻 - 自分の単調時刻。最小往復遅延のサンプルを採用。 */
export class ClockEstimator {
  best: ClockEstimate | null = null;

  add(t0: number, t1: number, t2: number, t3: number): boolean {
    if (![t0, t1, t2, t3].every(Number.isFinite) || t3 < t0 || t2 < t1) return false;
    const rttMs = t3 - t0 - (t2 - t1);
    const offsetMs = ((t1 - t0) + (t2 - t3)) / 2;
    if (rttMs < 0 || rttMs > 5000 || Math.abs(offsetMs) > 1e12) return false;
    if (!this.best || rttMs < this.best.rttMs) this.best = { offsetMs, rttMs };
    return true;
  }
}
