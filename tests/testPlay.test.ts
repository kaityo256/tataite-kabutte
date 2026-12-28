import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestPlay } from '../src/game/testPlay';
import type { PlaybackResult } from '../src/audio/audioManager';
import { ACTION_LIMIT_MS } from '../src/config';

function setup(hand = 0.4, action = 0, reaction = 0) {
  let finishCue!: (result: PlaybackResult) => void;
  const audio = {
    prepare: vi.fn(async () => {}),
    playCue: vi.fn(() => new Promise<PlaybackResult>((resolve) => { finishCue = resolve; })),
    stop: vi.fn(),
  };
  const values = [hand, action, reaction]; let index = 0;
  const random = vi.fn(() => values[index++ % 3]!);
  const change = vi.fn();
  let now = 0;
  const game = new TestPlay(audio, change, random, () => now);
  return { game, audio, random, change,
    finish: (result: PlaybackResult = 'ended') => finishCue(result),
    time: (ms: number) => { now = ms; },
  };
}

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const start = async (s: ReturnType<typeof setup>, target: 3 | 5 = 3) => {
  s.game.start(); s.game.chooseTarget(target); await flush();
  await vi.advanceTimersByTimeAsync(1000);
};
const reveal = async (s: ReturnType<typeof setup>, hand: 'rock' | 'scissors' | 'paper' = 'rock') => {
  s.game.chooseHand(hand); s.finish(); await flush();
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('ランダムな相手', () => {
  it.each([[0, 'rock'], [0.4, 'scissors'], [0.999, 'paper']] as const)('乱数%sで%sを選ぶ', async (random, hand) => {
    const s = setup(random); await start(s);
    expect(s.game.snapshot.opponentHand).toBeNull();
    expect(s.random).toHaveBeenCalledTimes(3);
    await reveal(s, 'rock');
    expect(s.game.snapshot.opponentHand).toBe(hand);
  });
  it.each([[0, 'attack'], [0.999, 'defend']] as const)('手の勝敗に関係なく行動%sを抽選', async (random, action) => {
    const s = setup(0.4, random); await start(s); await reveal(s);
    s.game.act('attack');
    await vi.advanceTimersByTimeAsync(150);
    expect(s.game.snapshot.opponentAction?.action).toBe(action);
    expect(s.game.snapshot.opponentAction?.reactionMs).toBe(150);
  });
  it('抽選は自分の手を選ぶ前に一度だけ行う', async () => {
    const s = setup(); await start(s);
    expect(s.random).toHaveBeenCalledTimes(3);
    s.game.chooseHand('rock'); s.game.chooseHand('paper');
    expect(s.random).toHaveBeenCalledTimes(3);
    expect(s.audio.playCue).toHaveBeenCalledOnce();
    expect(s.game.snapshot.hand).toBe('rock');
    s.finish(); await flush();
    expect(s.game.snapshot.opponentHand).toBe('scissors');
  });
});

describe('掛け声と行動受付', () => {
  it('自然終了前は手を伏せ、時間経過だけでは公開しない', async () => {
    const s = setup(); await start(s);
    s.game.chooseHand('rock');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(s.game.snapshot.phase).toBe('cue');
    expect(s.game.snapshot.opponentHand).toBeNull();
    expect(s.game.act('attack')).toBe(false);
    s.time(20_000); s.finish(); await flush();
    expect(s.game.snapshot.phase).toBe('action');
    expect(s.game.snapshot.actionStartedAt).toBe(20_000);
  });
  it('あいこは無得点で再び同じ掛け声を使う', async () => {
    const s = setup(0); await start(s); await reveal(s);
    expect(s.game.snapshot.phase).toBe('tie');
    expect(s.game.snapshot.score?.points.host).toBe(0);
    await vi.advanceTimersByTimeAsync(800);
    expect(s.game.snapshot.phase).toBe('hand');
    expect(s.game.snapshot.hand).toBeNull();
    expect(s.game.snapshot.opponentHand).toBeNull();
    s.game.chooseHand('paper'); expect(s.audio.playCue).toHaveBeenCalledTimes(2);
  });
  it('先に押しても双方の行動確定まで判定しない・二重操作を拒否', async () => {
    const s = setup(); await start(s); await reveal(s);
    s.time(0); expect(s.game.act('attack')).toBe(true);
    s.time(1); expect(s.game.act('defend')).toBe(false);
    expect(s.game.snapshot.phase).toBe('action');
    await vi.advanceTimersByTimeAsync(150);
    expect(s.game.snapshot.phase).toBe('result');
    expect(s.game.snapshot.result?.outcome).toBe('hit');
    expect(s.game.snapshot.score?.points.host).toBe(1);
  });
  it.each([999, 1000, 1999, 2000, 2001])('押下時に%s msの境界を検証し、遅いタイマーに依存しない', async (ms) => {
    const s = setup(); await start(s); await reveal(s);
    s.time(ms);
    expect(s.game.act('defend')).toBe(ms < ACTION_LIMIT_MS);
    expect(s.game.snapshot.action?.action).toBe(ms < ACTION_LIMIT_MS ? 'defend' : 'none');
  });
  it('時間切れはnoneとnullで確定し、CPUの行動は隠しておく', async () => {
    const s = setup(); await start(s); await reveal(s);
    await vi.advanceTimersByTimeAsync(150);
    expect(s.game.snapshot.opponentAction).toBeNull();
    expect(s.game.snapshot.phase).toBe('action');
    await vi.advanceTimersByTimeAsync(ACTION_LIMIT_MS - 150);
    expect(s.game.snapshot.phase).toBe('result');
    expect(s.game.snapshot.action).toEqual({ action: 'none', reactionMs: null });
    expect(s.game.snapshot.result?.outcome).toBe('foul-hit');
  });
  it('ジャンケン敗者も攻撃でき、反則として勝者へ得点', async () => {
    const s = setup(0.999, 0.999); await start(s); await reveal(s);
    expect(s.game.snapshot.rpsWinner).toBe('guest');
    s.time(0); expect(s.game.act('attack')).toBe(true);
    await vi.advanceTimersByTimeAsync(150);
    expect(s.game.snapshot.result).toEqual({ outcome: 'foul-hit', points: 1, awardedTo: 'guest' });
    expect(s.game.snapshot.message).toContain('反則');
  });
});

describe('試合と後始末', () => {
  it.each([3, 5] as const)('%s点で終了し、再戦は通算を維持・タイトルへ戻ると破棄', async (target) => {
    const s = setup(); await start(s, target);
    s.game.chooseTarget(target === 3 ? 5 : 3);
    expect(s.game.snapshot.score?.target).toBe(target);
    for (let i = 0; i < target; i++) {
      await reveal(s); s.game.act('attack');
      await vi.advanceTimersByTimeAsync(150);
      expect(s.game.snapshot.score?.points.host).toBe(i + 1);
      expect(s.game.act('attack')).toBe(false);
      await vi.advanceTimersByTimeAsync(1500);
    }
    expect(s.game.snapshot.phase).toBe('finished');
    expect(s.game.snapshot.score?.wins).toEqual({ host: 1, guest: 0 });
    s.game.rematch(); s.game.chooseTarget(3); await flush(); await vi.advanceTimersByTimeAsync(1000);
    expect(s.game.snapshot.score?.points).toEqual({ host: 0, guest: 0 });
    expect(s.game.snapshot.score?.wins).toEqual({ host: 1, guest: 0 });
    s.game.end(); expect(s.game.snapshot.score).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    s.game.start(); expect(s.game.snapshot.score).toBeNull();
  });
  it('終了後や中断後に古い音声が終了しても進行しない', async () => {
    const s = setup(); await start(s); s.game.chooseHand('rock');
    s.game.end(); s.finish(); await flush();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(s.game.snapshot.phase).toBe('inactive');
    expect(vi.getTimerCount()).toBe(0);
  });
  it('音声を停止した場合は無得点で中断し、操作で再開する', async () => {
    const s = setup(); await start(s); s.game.chooseHand('rock');
    s.finish('stopped'); await flush();
    expect(s.game.snapshot.phase).toBe('paused');
    expect(s.game.snapshot.score?.points.host).toBe(0);
    s.game.resume(); await flush(); await vi.advanceTimersByTimeAsync(0);
    expect(s.game.snapshot.phase).toBe('hand');
  });
  it('行動中のバックグラウンド化は無得点でラウンドを破棄', async () => {
    const s = setup(); await start(s); await reveal(s);
    s.game.act('attack'); s.game.pause();
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.game.snapshot.phase).toBe('paused');
    expect(s.game.snapshot.score?.points.host).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('判定後の中断は確定したポイントを二重加算しない', async () => {
    const s = setup(); await start(s); await reveal(s); s.game.act('attack');
    await vi.advanceTimersByTimeAsync(150);
    expect(s.game.snapshot.score?.points.host).toBe(1);
    s.game.pause(); s.game.resume(); await flush(); await vi.advanceTimersByTimeAsync(0);
    expect(s.game.snapshot.phase).toBe('hand');
    expect(s.game.snapshot.score?.points.host).toBe(1);
  });
  it('音声失敗は得点せず、再試行で復帰できる', async () => {
    const s = setup(); s.audio.prepare.mockRejectedValueOnce(new Error('音声がありません'));
    s.game.start(); s.game.chooseTarget(3); await flush();
    expect(s.game.snapshot.phase).toBe('error');
    expect(s.game.snapshot.message).toBe('音声がありません');
    expect(s.game.snapshot.score?.points.host).toBe(0);
    s.game.resume(); await flush(); await vi.advanceTimersByTimeAsync(0);
    expect(s.game.snapshot.phase).toBe('hand');
  });
  it('最終得点確定後の中断・再開でも通算は一度だけ更新', async () => {
    const s = setup(); await start(s);
    for (let i = 0; i < 3; i++) {
      await reveal(s); s.game.act('attack'); await vi.advanceTimersByTimeAsync(150);
      if (i < 2) await vi.advanceTimersByTimeAsync(1500);
    }
    s.game.pause(); s.game.resume();
    expect(s.game.snapshot.phase).toBe('finished');
    expect(s.game.snapshot.score?.wins.host).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
