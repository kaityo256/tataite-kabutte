import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MultiplayerGame } from '../src/game/multiplayer';
import type { GameBody, GameTransport } from '../src/network/gameProtocol';
import type { Hand, PlayerId, Target } from '../src/types';
import type { PlaybackResult } from '../src/audio/audioManager';

class FakeAudio {
  cueDurationMs = 1000;
  hold = false;
  starts: number[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private resolve: ((result: PlaybackResult) => void) | null = null;
  constructor(private readonly now: () => number) {}
  prepare = vi.fn(async () => {});
  playCue = vi.fn((at = this.now()) => {
    this.stop(); this.starts.push(at);
    return new Promise<PlaybackResult>((resolve) => {
      this.resolve = resolve;
      if (!this.hold) this.timer = setTimeout(() => this.finish(), Math.max(0, at - this.now()) + this.cueDurationMs);
    });
  });
  finish(): void { clearTimeout(this.timer); const resolve = this.resolve; this.resolve = null; resolve?.('ended'); }
  stop = vi.fn(() => { clearTimeout(this.timer); const resolve = this.resolve; this.resolve = null; resolve?.('stopped'); });
}

function pair() {
  const listeners: Partial<Record<PlayerId, (body: GameBody) => void>> = {};
  const logs: { from: PlayerId; body: GameBody }[] = [];
  const disconnected: string[] = [];
  const offsets = { host: 1000, guest: 6500 };
  const games = {} as Record<PlayerId, MultiplayerGame>;
  const audio = {} as Record<PlayerId, FakeAudio>;
  const due = { host: 0, guest: 0 };
  let drop: (from: PlayerId, body: GameBody) => boolean = () => false;
  let latency: (from: PlayerId, body: GameBody) => number = () => 10;
  let transform: (from: PlayerId, body: GameBody) => GameBody = (_, body) => body;
  for (const role of ['host', 'guest'] as const) {
    const remote = role === 'host' ? 'guest' : 'host';
    const now = () => performance.now() + offsets[role];
    audio[role] = new FakeAudio(now);
    const transport: GameTransport = {
      role,
      subscribe: (listener) => { listeners[role] = listener; return () => { delete listeners[role]; }; },
      send: (body) => {
        logs.push({ from: role, body: structuredClone(body) });
        if (!drop(role, body)) {
          const copy = structuredClone(transform(role, body));
          due[role] = Math.max(due[role], performance.now() + latency(role, body));
          setTimeout(() => listeners[remote]?.(copy), due[role] - performance.now());
        }
        return true;
      },
      disconnect: (message) => { disconnected.push(message); games.host.end(); games.guest.end(); },
    };
    games[role] = new MultiplayerGame(transport, audio[role], () => {}, now);
  }
  return { games, audio, logs, disconnected, offsets,
    setDrop: (fn: typeof drop) => { drop = fn; }, setLatency: (fn: typeof latency) => { latency = fn; },
    setTransform: (fn: typeof transform) => { transform = fn; },
    inject: (to: PlayerId, body: GameBody) => listeners[to]?.(structuredClone(body)),
  };
}
type Session = ReturnType<typeof pair>;
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const until = async (s: Session, phase: string, roles: PlayerId[] = ['host', 'guest']) => {
  for (let i = 0; i < 2500; i++) {
    if (roles.every((role) => s.games[role].snapshot.phase === phase && (phase !== 'paused' || !s.games[role].snapshot.resumeLocked))) return;
    if (s.disconnected.length) throw new Error(`Disconnected: ${s.disconnected.join(', ')}`);
    await advance(10);
  }
  throw new Error(`Waiting for ${phase}: ${s.games.host.snapshot.phase}/${s.games.guest.snapshot.phase}`);
};
const connect = async (s: Session) => { s.games.host.start(); s.games.guest.start(); await until(s, 'choice'); };
const start = async (s: Session, a: Target = 3, b: Target = 3) => {
  await connect(s); s.games.host.chooseTarget(a); s.games.guest.chooseTarget(b); await until(s, 'hand');
};
const hands = (s: Session, a: Hand = 'rock', b: Hand = 'scissors') => { s.games.host.chooseHand(a); s.games.guest.chooseHand(b); };
const actAt = async (s: Session, role: PlayerId, action: 'attack' | 'defend', reactionMs: number) => {
  const at = s.games[role].snapshot.actionStartedAt! - s.offsets[role] + reactionMs;
  await advance(Math.max(0, at - performance.now()));
  return s.games[role].act(action);
};
const hit = async (s: Session) => {
  hands(s); await until(s, 'action');
  await actAt(s, 'host', 'attack', 100); await actAt(s, 'guest', 'defend', 350);
  await until(s, 'result');
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('対戦準備と音声同期', () => {
  it('相互確認と時計差推定後に自動で選択へ進み、ユーザー待ちに期限を付けない', async () => {
    const s = pair(); await connect(s);
    const estimate = s.logs.find(({ body }) => body.type === 'CLOCK_SYNC')!.body;
    expect(estimate).toMatchObject({ offsetMs: 5500, rttMs: 20 });
    await advance(60_000);
    expect(s.games.host.snapshot.phase).toBe('choice');
    expect(s.disconnected).toEqual([]);
  });
  it('3/5の小さい方を採用し、二重選択を変更に使わない', async () => {
    const s = pair(); await connect(s);
    s.games.host.chooseTarget(5); s.games.host.chooseTarget(3);
    expect(s.games.host.snapshot.choiceLocked).toBe(true);
    s.games.guest.chooseTarget(3); await until(s, 'hand');
    expect(s.games.host.snapshot.score?.target).toBe(3); expect(s.games.guest.snapshot.score?.target).toBe(3);
    await advance(60_000); expect(s.disconnected).toEqual([]);
  });
  it('相手待ちで手を隠し、自然終了時刻を両方の時計に予約する', async () => {
    const s = pair(); await start(s);
    s.games.host.chooseHand('rock'); s.games.host.chooseHand('paper');
    await advance(5000);
    expect(s.games.host.snapshot.hand).toBe('rock'); expect(s.games.host.snapshot.opponentHand).toBeNull();
    expect(s.audio.host.starts).toEqual([]);
    s.games.guest.chooseHand('scissors'); await until(s, 'cue');
    expect(s.audio.guest.starts[0]! - s.audio.host.starts[0]!).toBe(5500);
    expect(s.games.host.snapshot.opponentHand).toBeNull(); expect(s.games.guest.snapshot.opponentHand).toBeNull();
    await until(s, 'action');
    expect(s.games.host.snapshot.opponentHand).toBe('scissors'); expect(s.games.guest.snapshot.opponentHand).toBe('rock');
  });
  it('音声終了を一方だけ遅らせても相対反応時間で判定', async () => {
    const s = pair(); await start(s); s.audio.guest.hold = true;
    hands(s); await until(s, 'action', ['host']);
    expect(s.games.guest.snapshot.phase).toBe('cue');
    expect(s.games.guest.snapshot.opponentHand).toBeNull();
    await actAt(s, 'host', 'attack', 200);
    s.audio.guest.finish(); await advance(10);
    await actAt(s, 'guest', 'defend', 100);
    await until(s, 'result');
    expect(s.games.host.snapshot.result?.outcome).toBe('guard');
    expect(s.games.host.snapshot.score?.points.host).toBe(0);
  });
  it('あいこ結果が先に届いても、音声が終わるまで相手の手を開示しない', async () => {
    const s = pair(); await start(s); s.audio.guest.hold = true;
    hands(s, 'rock', 'rock'); await until(s, 'tie', ['host']); await advance(100);
    expect(s.games.guest.snapshot.phase).toBe('cue'); expect(s.games.guest.snapshot.opponentHand).toBeNull();
    s.audio.guest.finish(); await until(s, 'tie');
    expect(s.games.guest.snapshot.opponentHand).toBe('rock');
    await until(s, 'hand');
    expect(s.games.host.snapshot.score?.points).toEqual({ host: 0, guest: 0 });
    expect(s.logs.some(({ body }) => body.type === 'ACTION')).toBe(false);
  });
  it('予定を受理できなければキャンセルして再予約する', async () => {
    const s = pair(); let rejected = false;
    s.setTransform((_, body) => { if (body.type === 'CUE_SCHEDULE' && !rejected) { rejected = true; return { ...body, startAt: 0 }; } return body; });
    await start(s); hands(s); await until(s, 'action');
    expect(s.logs.some(({ body }) => body.type === 'CUE_CANCEL')).toBe(true);
    expect(s.audio.host.starts).toHaveLength(1); expect(s.audio.guest.starts).toHaveLength(1);
  });
  it('予約の受理が繰り返し失敗したら双方を中断し、片方だけ再生しない', async () => {
    const s = pair(); s.setTransform((_, body) => body.type === 'CUE_SCHEDULE' ? { ...body, startAt: 0 } : body);
    await start(s); hands(s); await until(s, 'paused');
    expect(s.audio.host.starts).toEqual([]); expect(s.audio.guest.starts).toEqual([]);
  });
  it('掛け声の長さが違う場合は無得点で中断', async () => {
    const s = pair(); s.audio.guest.cueDurationMs = 1200;
    await start(s); hands(s); await until(s, 'paused');
    expect(s.audio.host.starts).toEqual([]); expect(s.games.host.snapshot.score?.points.host).toBe(0);
  });
});

describe('両端末の判定・得点', () => {
  it('ホストで一度だけ加点し、ゲスト側は自分を右へ反転する', async () => {
    const s = pair(); await start(s); await hit(s);
    expect(s.games.host.snapshot.score?.points).toEqual({ host: 1, guest: 0 });
    expect(s.games.guest.snapshot.score?.points).toEqual({ host: 0, guest: 1 });
    expect(s.games.host.snapshot.result?.awardedTo).toBe('host');
    expect(s.games.guest.snapshot.result?.awardedTo).toBe('guest');
    const report = s.logs.find(({ body }) => body.type === 'ROUND_RESULT')!.body;
    s.inject('guest', report); s.inject('guest', report);
    expect(s.games.guest.snapshot.score?.points.guest).toBe(1);
  });
  it('通信到着順が違っても反応時間を比較する', async () => {
    const s = pair(); await start(s);
    s.setLatency((from, body) => from === 'host' && body.type === 'ACTION' ? 600 : 10);
    hands(s); await until(s, 'action');
    await actAt(s, 'guest', 'defend', 100); await actAt(s, 'host', 'attack', 200);
    await until(s, 'result');
    expect(s.games.host.snapshot.result?.outcome).toBe('guard');
    expect(s.games.guest.snapshot.result?.outcome).toBe('guard');
  });
  it('敗者も攻撃でき、反則と勝者へのポイントを同期', async () => {
    const s = pair(); await start(s); hands(s); await until(s, 'action');
    await actAt(s, 'guest', 'attack', 100); await actAt(s, 'host', 'defend', 110);
    expect(s.games.host.act('attack')).toBe(false);
    await until(s, 'result');
    expect(s.games.host.snapshot.result).toEqual({ outcome: 'foul-guard', points: 1, awardedTo: 'host' });
    expect(s.games.guest.snapshot.result).toEqual({ outcome: 'foul-guard', points: 1, awardedTo: 'guest' });
  });
  it('双方の時間切れは明示的なnoneを送り、加点しない', async () => {
    const s = pair(); await start(s); hands(s); await until(s, 'action');
    await advance(1000);
    expect(s.games.host.snapshot.phase).toBe('action'); expect(s.games.host.snapshot.action).toBeNull();
    expect(s.games.guest.snapshot.phase).toBe('action'); expect(s.games.guest.snapshot.action).toBeNull();
    await until(s, 'result');
    const actions = s.logs.filter(({ body }) => body.type === 'ACTION').map(({ body }) => (body as Extract<GameBody, { type: 'ACTION' }>).record);
    expect(actions).toEqual([{ action: 'none', reactionMs: null }, { action: 'none', reactionMs: null }]);
    expect(s.games.host.snapshot.result?.outcome).toBe('no-point');
  });
  it('1秒を過ぎても2秒未満の入力で双方の判定を同期する', async () => {
    const s = pair(); await start(s); hands(s); await until(s, 'action');
    expect(await actAt(s, 'host', 'attack', 1500)).toBe(true);
    expect(await actAt(s, 'guest', 'defend', 1800)).toBe(true);
    await until(s, 'result');
    expect(s.games.host.snapshot.result?.outcome).toBe('hit');
    expect(s.games.host.snapshot.action?.reactionMs).toBe(1500);
    expect(s.games.guest.snapshot.action?.reactionMs).toBe(1800);
  });
  it('相手のACTIONが届かないことをnoneにせず、通信異常で終了', async () => {
    const s = pair(); s.setDrop((from, body) => from === 'guest' && body.type === 'ACTION');
    await start(s); hands(s); await until(s, 'action');
    s.games.host.act('attack'); s.games.guest.act('defend');
    await advance(12_000);
    expect(s.disconnected.length).toBeGreaterThan(0);
    expect(s.logs.some(({ body }) => body.type === 'ROUND_RESULT')).toBe(false);
  });
  it.each([3, 5] as const)('%s点で試合終了し、双方の同意で再戦・通算を保持', async (target) => {
    const s = pair(); await start(s, target, target);
    for (let i = 0; i < target; i++) { await hit(s); await until(s, i === target - 1 ? 'finished' : 'hand'); }
    expect(s.games.host.snapshot.message).toBe('あなたのかち！'); expect(s.games.guest.snapshot.message).toBe('あなたのまけ！');
    expect(s.games.host.snapshot.score?.wins).toEqual({ host: 1, guest: 0 });
    expect(s.games.guest.snapshot.score?.wins).toEqual({ host: 0, guest: 1 });
    s.games.host.rematch(); await advance(30_000);
    expect(s.games.host.snapshot.phase).toBe('finished'); expect(s.disconnected).toEqual([]);
    s.games.guest.rematch(); await until(s, 'choice');
    expect(s.games.host.snapshot.score?.wins.host).toBe(1);
    s.games.host.chooseTarget(5); s.games.guest.chooseTarget(3); await until(s, 'hand');
    expect(s.games.guest.snapshot.score?.target).toBe(3);
    expect(s.games.guest.snapshot.score?.points).toEqual({ host: 0, guest: 0 });
  });
});

describe('中断・入力検証・後始末', () => {
  it('片方の再開だけでは進まず、双方の操作で無得点の次ラウンドへ', async () => {
    const s = pair(); await start(s); hands(s); await until(s, 'cue');
    s.games.guest.pause(); await until(s, 'paused');
    await advance(2000);
    expect(s.games.host.snapshot.score?.points.host).toBe(0);
    s.games.guest.resume(); await advance(20_000);
    expect(s.games.host.snapshot.phase).toBe('paused'); expect(s.disconnected).toEqual([]);
    s.games.host.resume(); await until(s, 'hand');
    expect(s.games.host.snapshot.round).toBe(2); expect(s.games.guest.snapshot.hand).toBeNull();
  });
  it('判定直後にゲストが中断しても確定済みの得点を保持し、二重加算しない', async () => {
    const s = pair(); await start(s);
    s.setLatency((from, body) => from === 'host' && body.type === 'ACTION' ? 300 : 10);
    hands(s); await until(s, 'action');
    await actAt(s, 'host', 'attack', 100); await actAt(s, 'guest', 'defend', 200);
    await advance(15); s.games.guest.pause();
    await until(s, 'paused');
    expect(s.games.host.snapshot.score?.points.host).toBe(1); expect(s.games.guest.snapshot.score?.points.guest).toBe(1);
    s.games.host.resume(); s.games.guest.resume(); await until(s, 'hand');
    expect(s.games.host.snapshot.score?.points.host).toBe(1);
  });
  it('音声準備の失敗を双方へ通知して中断し、再試行できる', async () => {
    const s = pair(); await start(s); s.audio.guest.prepare.mockRejectedValueOnce(new Error('decode'));
    hands(s); await until(s, 'paused');
    expect(s.audio.host.starts).toEqual([]);
    s.games.host.resume(); s.games.guest.resume(); await until(s, 'hand');
  });
  it('中断要求と次ラウンド開始が行き違っても、新しいラウンドを双方で中断する', async () => {
    const s = pair(); await start(s); await hit(s);
    s.setLatency((from, body) => from === 'host' && body.type === 'ROUND_BEGIN' ? 200 : 10);
    await until(s, 'hand', ['host']);
    expect(s.games.guest.snapshot.phase).toBe('result');
    s.games.guest.pause(); await until(s, 'paused');
    expect(s.games.host.snapshot.round).toBe(2); expect(s.games.guest.snapshot.round).toBe(2);
    expect(s.games.guest.snapshot.score?.points.guest).toBe(1);
    s.games.host.resume(); s.games.guest.resume(); await until(s, 'hand');
    expect(s.games.guest.snapshot.round).toBe(3);
  });
  it('過去のラウンドの手とACTIONを無視する', async () => {
    const s = pair(); await start(s); await hit(s); await until(s, 'hand');
    s.inject('host', { type: 'HAND_COMMIT', matchId: 1, roundId: 1, hand: 'paper' });
    s.inject('host', { type: 'ACTION', matchId: 1, roundId: 1, record: { action: 'attack', reactionMs: 0 } });
    expect(s.games.host.snapshot.phase).toBe('hand'); expect(s.disconnected).toEqual([]);
  });
  it('ゲストからの得点確定や未来のラウンドを拒否', async () => {
    const s = pair(); await start(s);
    s.inject('host', { type: 'ROUND_BEGIN', matchId: 1, roundId: 2 });
    expect(s.disconnected.length).toBe(1);
  });
  it('ゲストは整合しない得点を受理しない', async () => {
    const s = pair(); await start(s); await hit(s); await until(s, 'hand');
    hands(s); await until(s, 'action');
    const bogus: GameBody = { type: 'ROUND_RESULT', matchId: 1, roundId: 2,
      hands: { host: 'rock', guest: 'scissors' }, actions: null, result: null, points: { host: 2, guest: 0 }, wins: { host: 0, guest: 0 } };
    s.inject('guest', bogus); expect(s.disconnected.length).toBe(1);
  });
  it('終了で音声・タイマー・受信購読・通算を破棄', async () => {
    const s = pair(); await start(s); hands(s); await until(s, 'cue');
    s.games.host.end(); s.games.guest.end();
    await advance(30_000);
    expect(s.games.host.snapshot.phase).toBe('inactive'); expect(s.games.host.snapshot.score).toBeNull();
    expect(vi.getTimerCount()).toBe(0); expect(s.disconnected).toEqual([]);
    await connect(s);
    expect(s.games.host.snapshot.score?.wins).toEqual({ host: 0, guest: 0 });
  });
});

describe('ふたりで遊ぶの通算行動成績', () => {
  it('自分の反応時間と正解行動を、結果の勝敗とは独立に集計する', async () => {
    const s = pair(); await start(s); await hit(s);
    expect(s.games.host.snapshot.statistics).toEqual({ rounds: 1, correctActions: 1, reactionCount: 1, totalReactionMs: 100 });
    expect(s.games.guest.snapshot.statistics).toEqual({ rounds: 1, correctActions: 1, reactionCount: 1, totalReactionMs: 350 });
    const report = s.logs.find(({ body }) => body.type === 'ROUND_RESULT')!.body;
    s.inject('guest', report); s.inject('guest', report);
    expect(s.games.guest.snapshot.statistics.rounds).toBe(1);
    await until(s, 'hand'); hands(s); await until(s, 'action');
    await actAt(s, 'host', 'defend', 100); await actAt(s, 'guest', 'attack', 200);
    await until(s, 'result');
    expect(s.games.host.snapshot.statistics).toEqual({ rounds: 2, correctActions: 1, reactionCount: 2, totalReactionMs: 200 });
    expect(s.games.guest.snapshot.statistics).toEqual({ rounds: 2, correctActions: 1, reactionCount: 2, totalReactionMs: 550 });
  });
  it('あいこ・未確定中断を除外し、時間切れを不正解として記録する', async () => {
    const s = pair(); await start(s); hands(s, 'rock', 'rock'); await until(s, 'tie');
    expect(s.games.host.snapshot.statistics.rounds).toBe(0); expect(s.games.guest.snapshot.statistics.rounds).toBe(0);
    await until(s, 'hand'); hands(s); await until(s, 'action');
    s.games.host.act('attack'); s.games.host.pause(); await until(s, 'paused');
    expect(s.games.host.snapshot.statistics.rounds).toBe(0); expect(s.games.guest.snapshot.statistics.rounds).toBe(0);
    s.games.host.resume(); s.games.guest.resume(); await until(s, 'hand');
    hands(s); await until(s, 'result');
    for (const game of Object.values(s.games)) {
      expect(game.snapshot.statistics).toEqual({ rounds: 1, correctActions: 0, reactionCount: 0, totalReactionMs: 0 });
    }
  });
  it('判定直後の中断でも受理済み成績を維持し、再開後に二重集計しない', async () => {
    const s = pair(); await start(s);
    s.setLatency((from, body) => from === 'host' && body.type === 'ACTION' ? 300 : 10);
    hands(s); await until(s, 'action');
    await actAt(s, 'host', 'attack', 100); await actAt(s, 'guest', 'defend', 200);
    await advance(15); s.games.guest.pause(); await until(s, 'paused');
    for (const game of Object.values(s.games)) expect(game.snapshot.statistics.rounds).toBe(1);
    expect(s.games.guest.snapshot.statistics.totalReactionMs).toBe(200);
    s.games.host.resume(); s.games.guest.resume(); await until(s, 'hand');
    for (const game of Object.values(s.games)) expect(game.snapshot.statistics.rounds).toBe(1);
  });
  it('再戦で引き継ぎ、終了・再接続時にリセットする', async () => {
    const s = pair(); await start(s);
    for (let i = 0; i < 3; i++) { await hit(s); await until(s, i === 2 ? 'finished' : 'hand'); }
    s.games.host.rematch(); s.games.guest.rematch(); await until(s, 'choice');
    for (const game of Object.values(s.games)) expect(game.snapshot.statistics.rounds).toBe(3);
    s.games.host.chooseTarget(3); s.games.guest.chooseTarget(5); await until(s, 'hand');
    expect(s.games.host.snapshot.statistics.totalReactionMs).toBe(300);
    expect(s.games.guest.snapshot.statistics.totalReactionMs).toBe(1050);
    s.games.host.end(); s.games.guest.end();
    for (const game of Object.values(s.games)) expect(game.snapshot.statistics.rounds).toBe(0);
    await connect(s);
    for (const game of Object.values(s.games)) expect(game.snapshot.statistics).toEqual({ rounds: 0, correctActions: 0, reactionCount: 0, totalReactionMs: 0 });
  });
});
