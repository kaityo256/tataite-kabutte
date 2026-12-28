import { describe, expect, it } from 'vitest';
import { chooseTarget, isActionRecord, judgeActions, judgeRps } from '../src/game/rules';
import type { ActionRecord, Hand } from '../src/types';

const action = (action: 'attack' | 'defend' | 'none', reactionMs = 100): ActionRecord =>
  action === 'none' ? { action, reactionMs: null } : { action, reactionMs };

describe('ジャンケン全9通り', () => {
  const hands: Hand[] = ['rock', 'scissors', 'paper'];
  const expected = [[0, 1, -1], [-1, 0, 1], [1, -1, 0]];
  hands.forEach((a, i) => hands.forEach((b, j) => {
    it(`${a} vs ${b}`, () => expect(judgeRps(a, b)).toBe(expected[i]![j]));
  }));
});

it.each([[3, 3, 3], [3, 5, 3], [5, 3, 3], [5, 5, 5]] as const)('目標点 %s / %s → %s', (a, b, expected) => {
  expect(chooseTarget(a, b)).toBe(expected);
});

describe('行動全9通り（同時操作）', () => {
  it.each([
    ['attack', 'attack', 1, 'foul-hit'], ['attack', 'defend', 0, 'guard'], ['attack', 'none', 1, 'hit'],
    ['defend', 'attack', 1, 'foul-guard'], ['defend', 'defend', 0, 'no-point'], ['defend', 'none', 0, 'no-point'],
    ['none', 'attack', 1, 'foul-hit'], ['none', 'defend', 0, 'no-point'], ['none', 'none', 0, 'no-point'],
  ] as const)('%s / %s → %s点 %s', (w, l, points, outcome) => {
    for (const winner of ['host', 'guest'] as const) {
      expect(judgeActions(winner, action(w), action(l))).toEqual({ outcome, points, awardedTo: points ? winner : null });
    }
  });
});

describe('同時閾値の境界', () => {
  it.each([19.999, 20, 20.001])('攻撃対防御の差 %s ms', (difference) => {
    expect(judgeActions('host', action('attack', 100), action('defend', 100 + difference)).outcome)
      .toBe(difference > 20 ? 'hit' : 'guard');
  });
  it.each([19.999, 20, 20.001])('攻撃対攻撃の差 %s ms', (difference) => {
    expect(judgeActions('host', action('attack', 100), action('attack', 100 + difference)).outcome)
      .toBe(difference > 20 ? 'hit' : 'foul-hit');
  });
  it('敗者の攻撃・防御が先', () => {
    expect(judgeActions('host', action('attack', 200), action('defend', 100)).outcome).toBe('guard');
    expect(judgeActions('host', action('attack', 200), action('attack', 100)).outcome).toBe('foul-hit');
  });
  it.each([19.999, 20, 20.001])('反則に対する防御の遅れ %s ms', (difference) => {
    const result = judgeActions('guest', action('defend', 100 + difference), action('attack', 100));
    expect(result).toEqual({ outcome: difference > 20 ? 'foul-hit' : 'foul-guard', points: 1, awardedTo: 'guest' });
  });
  it('閾値0では同時のみを同時とする', () => {
    expect(judgeActions('host', action('attack', 0), action('defend', 0), 0).points).toBe(0);
    expect(judgeActions('host', action('attack', 0), action('defend', 0.001), 0).points).toBe(1);
  });
});

describe('行動の入力検証', () => {
  it.each([0, 999, 1000, 1500, 1999, 1999.999])('%s ms は有効', (ms) => expect(isActionRecord(action('attack', ms))).toBe(true));
  it.each([-1, 2000, 2001, NaN, Infinity, -Infinity])('%s ms は無効', (ms) => {
    expect(isActionRecord(action('attack', ms))).toBe(false);
    expect(() => judgeActions('host', action('attack', ms), action('none'))).toThrow();
  });
  it.each([null, {}, { action: 'none', reactionMs: 0 }, { action: 'attack', reactionMs: null }, { action: 'other', reactionMs: 5 }])('不正な記録を拒否', (record) => {
    expect(isActionRecord(record)).toBe(false);
  });
  it.each([-1, NaN, Infinity])('不正な閾値 %s を拒否', (threshold) => {
    expect(() => judgeActions('host', action('none'), action('none'), threshold)).toThrow();
  });
});
