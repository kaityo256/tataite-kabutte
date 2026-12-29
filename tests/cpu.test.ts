import { describe, expect, it } from 'vitest';
import { CPU_PROFILES, isCpuDifficulty, uniformReactionTime } from '../src/game/cpu';

describe('CPUの行動方針', () => {
  it.each([true, false])('よわいは勝敗(%s)と無関係に攻撃・防御を半々に選ぶ', (won) => {
    expect(CPU_PROFILES.easy.chooseAction(won, 0)).toBe('attack');
    expect(CPU_PROFILES.easy.chooseAction(won, 0.499999)).toBe('attack');
    expect(CPU_PROFILES.easy.chooseAction(won, 0.5)).toBe('defend');
    expect(CPU_PROFILES.easy.chooseAction(won, 0.999999)).toBe('defend');
  });
  it.each([true, false])('そこそこつよいは勝敗(%s)に応じた正解を2/3の確率で選ぶ', (won) => {
    const correct = won ? 'attack' : 'defend';
    const wrong = won ? 'defend' : 'attack';
    expect(CPU_PROFILES.normal.chooseAction(won, 0)).toBe(correct);
    expect(CPU_PROFILES.normal.chooseAction(won, 2 / 3 - Number.EPSILON)).toBe(correct);
    expect(CPU_PROFILES.normal.chooseAction(won, 2 / 3)).toBe(wrong);
    expect(CPU_PROFILES.normal.chooseAction(won, 0.999999)).toBe(wrong);
    const actions = Array.from({ length: 300 }, (_, i) => CPU_PROFILES.normal.chooseAction(won, (i + 0.5) / 300));
    expect(actions.filter((action) => action === correct)).toHaveLength(200);
  });
  it.each([true, false])('つよいは勝敗(%s)に応じて常に正解を選ぶ', (won) => {
    for (const roll of [0, 0.5, 2 / 3, 0.999999]) {
      expect(CPU_PROFILES.hard.chooseAction(won, roll)).toBe(won ? 'attack' : 'defend');
    }
  });
  it('入力した難易度を検証する', () => {
    for (const value of ['easy', 'normal', 'hard']) expect(isCpuDifficulty(value)).toBe(true);
    for (const value of ['unknown', '__proto__', null, 0]) expect(isCpuDifficulty(value)).toBe(false);
  });
});

describe('反応時間の分布', () => {
  it.each(['easy', 'normal', 'hard'] as const)('%sの全範囲を0.5〜1.5秒の一様分布に対応させる', (difficulty) => {
    const sample = CPU_PROFILES[difficulty].sampleReactionMs;
    expect(sample(() => 0)).toBe(500);
    expect(sample(() => 0.25)).toBe(750);
    expect(sample(() => 0.5)).toBe(1000);
    expect(sample(() => 0.75)).toBe(1250);
    expect(sample(() => 0.999999)).toBeCloseTo(1499.999);
    // 切り捨てて整数msに丸めず、入力の一様性を保持する。
    expect(sample(() => 0.123456)).toBeCloseTo(623.456);
  });
  it('同じ分布関数を別の範囲でも利用できる', () => {
    expect(uniformReactionTime(100, 300)(() => 0.25)).toBe(150);
  });
  it.each([[-1, 100], [500, 100], [NaN, 100], [0, Infinity]])('不正な範囲%s〜%sを拒否する', (min, max) => {
    expect(() => uniformReactionTime(min, max)).toThrow();
  });
});
