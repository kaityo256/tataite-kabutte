import { expect, it } from 'vitest';
import { ClockEstimator } from '../src/network/clock';

it('時計差と往復遅延を計算し、最小遅延を優先', () => {
  const clock = new ClockEstimator();
  expect(clock.add(100, 350, 360, 210)).toBe(true);
  expect(clock.best).toEqual({ offsetMs: 200, rttMs: 100 });
  clock.add(300, 510, 515, 325);
  expect(clock.best).toEqual({ offsetMs: 200, rttMs: 20 });
  clock.add(1000, 1300, 1300, 1200);
  expect(clock.best?.rttMs).toBe(20);
});
it.each([[NaN, 0, 0, 0], [0, Infinity, 0, 0], [5, 0, 0, 4], [0, 5, 4, 6], [0, 0, 10, 5], [0, 0, 0, 5001]])('不正・大幅な遅延のサンプルを拒否', (...times) => {
  const clock = new ClockEstimator();
  expect(clock.add(times[0]!, times[1]!, times[2]!, times[3]!)).toBe(false);
  expect(clock.best).toBeNull();
});
