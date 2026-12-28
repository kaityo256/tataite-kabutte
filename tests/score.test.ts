import { expect, it } from 'vitest';
import { applyResult, newMatch, recordFor } from '../src/game/score';
import type { RoundResult } from '../src/types';

const hit: RoundResult = { outcome: 'hit', points: 1, awardedTo: 'host' };
const guard: RoundResult = { outcome: 'guard', points: 0, awardedTo: null };

it.each([3, 5] as const)('%s点先取・通算は1勝・確定後は加算しない', (target) => {
  let state = newMatch(target);
  state = applyResult(state, 'no-point', guard);
  expect(state.points).toEqual({ host: 0, guest: 0 });
  for (let index = 0; index < target; index++) {
    state = applyResult(state, String(index), hit);
    expect(state.winner).toBe(index === target - 1 ? 'host' : null);
    expect(applyResult(state, String(index), hit)).toBe(state);
  }
  expect(state.wins).toEqual({ host: 1, guest: 0 });
  expect(recordFor(state, 'guest')).toEqual({ wins: 0, losses: 1 });
  expect(applyResult(state, 'after-end', hit)).toBe(state);
  const rematch = newMatch(5, state);
  expect(rematch.points).toEqual({ host: 0, guest: 0 });
  expect(rematch.wins).toEqual({ host: 1, guest: 0 });
  expect(rematch.winner).toBeNull();
  expect(rematch.settledRounds).toEqual([]);
  expect(newMatch(3).wins).toEqual({ host: 0, guest: 0 });
});

it('スコアの更新は元の状態を変更しない', () => {
  const state = newMatch(3);
  const updated = applyResult(state, 'round-1', hit);
  expect(state.points.host).toBe(0);
  expect(state.settledRounds).toEqual([]);
  expect(updated.points.host).toBe(1);
});

it('不整合な得点を拒否する', () => {
  expect(() => applyResult(newMatch(3), 'round-1', { outcome: 'guard', points: 1, awardedTo: 'host' })).toThrow();
  expect(() => applyResult(newMatch(3), '', hit)).toThrow();
});
