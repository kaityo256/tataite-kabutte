import { describe, expect, it } from 'vitest';
import { initialStatistics, recordAction, summarizeStatistics } from '../src/game/statistics';

describe('自分の通算行動成績', () => {
  it('未集計は0%や0msとせず未計測として扱う', () => {
    expect(summarizeStatistics(initialStatistics())).toEqual({ accuracy: null, averageReactionMs: null });
  });
  it.each([
    [true, 'attack', 1], [true, 'defend', 0], [false, 'attack', 0], [false, 'defend', 1],
  ] as const)('ジャンケン勝利%s、行動%sの正解数は%s', (wonRps, action, correct) => {
    const stats = recordAction(initialStatistics(), wonRps, { action, reactionMs: 250 });
    expect(stats).toEqual({ rounds: 1, correctActions: correct, reactionCount: 1, totalReactionMs: 250 });
  });
  it('間違った行動も平均に含め、時間切れは不正解とし平均には含めない', () => {
    let stats = recordAction(initialStatistics(), true, { action: 'attack', reactionMs: 100 });
    stats = recordAction(stats, false, { action: 'attack', reactionMs: 400 });
    stats = recordAction(stats, false, { action: 'none', reactionMs: null });
    expect(summarizeStatistics(stats).accuracy).toBeCloseTo(100 / 3);
    expect(summarizeStatistics(stats).averageReactionMs).toBe(250);
  });
  it('全て時間切れの場合は0%、平均未計測とする', () => {
    const stats = recordAction(initialStatistics(), true, { action: 'none', reactionMs: null });
    expect(summarizeStatistics(stats)).toEqual({ accuracy: 0, averageReactionMs: null });
  });
  it('正当な0msの入力も平均の分母に含め、元の成績を変更しない', () => {
    const original = initialStatistics();
    const first = recordAction(original, true, { action: 'attack', reactionMs: 0 });
    const second = recordAction(first, false, { action: 'defend', reactionMs: 100 });
    expect(summarizeStatistics(second)).toEqual({ accuracy: 100, averageReactionMs: 50 });
    expect(original).toEqual(initialStatistics());
    expect(first.reactionCount).toBe(1);
  });
});
