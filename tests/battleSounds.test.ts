import { describe, expect, it, vi } from 'vitest';
import { BattleSounds } from '../src/audio/battleSounds';
import { initialBattle, type BattleState } from '../src/game/state';
import type { RoundResult } from '../src/types';

const state = (result: RoundResult): BattleState => ({ ...initialBattle(), phase: 'result', result });
describe('対戦結果の効果音（両モード共通）', () => {
  it.each([
    ['hit', 'hammer', 1, 'host'], ['guard', 'guard', 0, null],
    ['foul-hit', 'foul', 1, 'guest'], ['foul-guard', 'foul', 1, 'host'],
  ] as const)('%sに対応する音を一度鳴らし、得点音を少し遅らせる', (outcome, sound, points, awardedTo) => {
    const audio = { playEffect: vi.fn(async () => true), stopEffects: vi.fn() };
    const sounds = new BattleSounds(audio);
    const result = state({ outcome, points, awardedTo });
    sounds.update(result); sounds.update({ ...result, message: '再描画' });
    sounds.update({ ...result, phase: 'finished' });
    expect(audio.playEffect.mock.calls).toEqual(points ? [[sound], ['point', 180]] : [[sound]]);
  });
  it('あいこ・無得点で鳴らさず、次ラウンドは同じ結果でも鳴らす', () => {
    const audio = { playEffect: vi.fn(async () => true), stopEffects: vi.fn() };
    const sounds = new BattleSounds(audio);
    sounds.update({ ...initialBattle(), phase: 'tie' });
    sounds.update(state({ outcome: 'no-point', points: 0, awardedTo: null }));
    expect(audio.playEffect).not.toHaveBeenCalled();
    for (let round = 1; round <= 2; round++) {
      sounds.update({ ...initialBattle(), phase: 'hand', round });
      sounds.update(state({ outcome: 'guard', points: 0, awardedTo: null }));
    }
    expect(audio.playEffect).toHaveBeenCalledTimes(2);
  });
  it.each(['paused', 'error', 'inactive'] as const)('%sで予約・再生中の音を止める', (phase) => {
    const audio = { playEffect: vi.fn(async () => true), stopEffects: vi.fn() };
    new BattleSounds(audio).update({ ...initialBattle(), phase });
    expect(audio.stopEffects).toHaveBeenCalledOnce();
  });
});
