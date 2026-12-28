import {
  ACTION_LIMIT_MS, AIKO_DISPLAY_MS, MATCH_START_DELAY_MS, RESULT_ANIMATION_MS,
  TEST_CPU_MAX_REACTION_MS, TEST_CPU_MIN_REACTION_MS,
} from '../config';
import type { AudioManager } from '../audio/audioManager';
import type { ActionRecord, Hand, PlayerId, RoundResult, Target } from '../types';
import { isHand, judgeActions, judgeRps } from './rules';
import { applyResult, newMatch, type ScoreState } from './score';

export type TestPhase = 'inactive' | 'choice' | 'starting' | 'hand' | 'cue' | 'action' | 'tie' | 'result' | 'finished' | 'paused' | 'error';
export interface TestState {
  phase: TestPhase;
  phaseStartedAt: number;
  round: number;
  score: ScoreState | null;
  hand: Hand | null;
  opponentHand: Hand | null;
  action: ActionRecord | null;
  opponentAction: ActionRecord | null;
  actionStartedAt: number | null;
  rpsWinner: PlayerId | null;
  result: RoundResult | null;
  message: string;
}

type CueAudio = Pick<AudioManager, 'prepare' | 'playCue' | 'stop'>;
const initial = (): TestState => ({ phase: 'inactive', phaseStartedAt: 0, round: 0, score: null,
  hand: null, opponentHand: null, action: null, opponentAction: null, actionStartedAt: null,
  rpsWinner: null, result: null, message: '' });

/** 1端末用のテストプレイ。host=自分、guest=ランダムな相手。通信状態は扱わない。 */
export class TestPlay {
  private state: TestState = initial();
  private cpuHand: Hand = 'rock';
  private cpuAction: ActionRecord = { action: 'attack', reactionMs: TEST_CPU_MIN_REACTION_MS };
  private actualCpuAction: ActionRecord | null = null;
  private generation = 0;
  private timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(
    private readonly audio: CueAudio,
    private readonly onChange: (state: TestState) => void,
    private readonly random: () => number = Math.random,
    private readonly now: () => number = () => performance.now(),
  ) {}

  get snapshot(): TestState { return this.state; }

  private update(patch: Partial<TestState>): void {
    this.state = { ...this.state, ...patch,
      phaseStartedAt: patch.phase && patch.phase !== this.state.phase ? this.now() : this.state.phaseStartedAt };
    this.onChange(this.state);
  }

  private invalidate(): void {
    this.generation++;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.audio.stop();
  }

  private later(callback: () => void, ms: number): void {
    const generation = this.generation;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (generation === this.generation) callback();
    }, ms);
    this.timers.add(timer);
  }

  start(): void {
    this.invalidate();
    this.state = initial();
    this.update({ phase: 'choice', message: '何点先取で遊びますか？' });
  }

  chooseTarget(target: Target): void {
    if (this.state.phase !== 'choice' || (target !== 3 && target !== 5)) return;
    this.update({ score: newMatch(target, this.state.score ?? undefined), round: 0 });
    this.prepareRound(MATCH_START_DELAY_MS, `${target}点先取！ 音声を準備しています…`);
  }

  private prepareRound(delay: number, message: string): void {
    this.invalidate();
    const generation = this.generation;
    this.update({ phase: 'starting', hand: null, opponentHand: null, action: null, opponentAction: null,
      rpsWinner: null, result: null, actionStartedAt: null, message });
    // この関数は勝負回数選択・再開ボタンのイベント内から呼ばれる。
    void this.audio.prepare().then(() => {
      if (generation !== this.generation) return;
      this.later(() => this.beginRound(), delay);
    }).catch((error: unknown) => { if (generation === this.generation) this.fail(error); });
  }

  private beginRound(): void {
    this.invalidate();
    this.cpuHand = (['rock', 'scissors', 'paper'] as const)[Math.floor(this.random() * 3)]!;
    this.cpuAction = {
      action: this.random() < 0.5 ? 'attack' : 'defend',
      reactionMs: TEST_CPU_MIN_REACTION_MS + Math.floor(this.random() * (TEST_CPU_MAX_REACTION_MS - TEST_CPU_MIN_REACTION_MS)),
    };
    this.actualCpuAction = null;
    this.update({ phase: 'hand', round: this.state.round + 1, hand: null, opponentHand: null,
      action: null, opponentAction: null, actionStartedAt: null, rpsWinner: null, result: null,
      message: 'グー・チョキ・パーを選んでください。' });
  }

  chooseHand(hand: Hand): void {
    if (this.state.phase !== 'hand' || !isHand(hand)) return;
    const generation = this.generation;
    this.update({ phase: 'cue', hand, message: 'たたいてかぶってジャンケンポン！' });
    void this.audio.playCue().then((result) => {
      if (generation !== this.generation || this.state.phase !== 'cue') return;
      if (result === 'ended') this.reveal();
      else this.pause('音声が中断されました。このラウンドは無得点でやり直します。');
    }).catch((error: unknown) => { if (generation === this.generation) this.fail(error); });
  }

  private reveal(): void {
    const rps = judgeRps(this.state.hand!, this.cpuHand);
    if (rps === 0) {
      this.update({ phase: 'tie', opponentHand: this.cpuHand, message: 'あいこ！ もう一度。' });
      this.later(() => this.beginRound(), AIKO_DISPLAY_MS);
      return;
    }
    this.update({ phase: 'action', opponentHand: this.cpuHand, rpsWinner: rps === 1 ? 'host' : 'guest',
      actionStartedAt: this.now(), message: rps === 1 ? 'ジャンケンに勝った！ 攻撃？ 防御？' : 'ジャンケンに負けた！ 攻撃？ 防御？' });
    this.later(() => {
      this.actualCpuAction = this.cpuAction;
      this.settle();
    }, this.cpuAction.reactionMs!);
    this.later(() => {
      if (this.state.phase !== 'action') return;
      if (!this.state.action) this.update({ action: { action: 'none', reactionMs: null } });
      this.settle();
    }, ACTION_LIMIT_MS);
  }

  act(action: 'attack' | 'defend'): boolean {
    if (this.state.phase !== 'action' || this.state.action || (action !== 'attack' && action !== 'defend')) return false;
    const reactionMs = this.now() - this.state.actionStartedAt!;
    if (reactionMs < 0) return false;
    if (reactionMs >= ACTION_LIMIT_MS) {
      this.update({ action: { action: 'none', reactionMs: null } });
      this.settle();
      return false;
    }
    this.update({ action: { action, reactionMs }, message: '行動を確定しました。相手を待っています…' });
    this.settle();
    return true;
  }

  private settle(): void {
    const self = this.state.action;
    const cpu = this.actualCpuAction;
    if (this.state.phase !== 'action' || !self || !cpu) return;
    const winner = this.state.rpsWinner!;
    const result = judgeActions(winner, winner === 'host' ? self : cpu, winner === 'host' ? cpu : self);
    const score = applyResult(this.state.score!, `round-${this.state.round}`, result);
    this.invalidate();
    this.update({ phase: 'result', opponentAction: cpu, result, score, message: resultMessage(result, self, cpu) });
    this.later(() => {
      if (score.winner) this.update({ phase: 'finished', message: score.winner === 'host' ? 'あなたのかち！' : 'あなたのまけ！' });
      else this.beginRound();
    }, RESULT_ANIMATION_MS);
  }

  pause(message = '画面を離れたため中断しました。「再開する」で続けられます。'): void {
    if (['inactive', 'choice', 'finished', 'paused', 'error'].includes(this.state.phase)) return;
    const scored = this.state.phase === 'result';
    this.invalidate();
    this.update({ phase: 'paused', actionStartedAt: null,
      message: scored ? '中断しました。確定済みの得点を保持して再開します。' : message });
  }

  resume(): void {
    if (!['paused', 'error'].includes(this.state.phase) || !this.state.score) return;
    if (this.state.score.winner) {
      this.update({ phase: 'finished', message: this.state.score.winner === 'host' ? 'あなたのかち！' : 'あなたのまけ！' });
    } else this.prepareRound(0, '再開の準備をしています…');
  }

  rematch(): void {
    if (this.state.phase !== 'finished') return;
    this.invalidate();
    this.update({ phase: 'choice', hand: null, opponentHand: null, action: null, opponentAction: null,
      actionStartedAt: null, result: null, rpsWinner: null, message: 'もういちど！ 何点先取で遊びますか？' });
  }

  end(): void {
    this.invalidate();
    this.state = initial();
    this.onChange(this.state);
  }

  private fail(error: unknown): void {
    this.invalidate();
    this.update({ phase: 'error', actionStartedAt: null,
      message: error instanceof Error ? error.message : '音声を再生できません。もう一度お試しください。' });
  }
}

function resultMessage(result: RoundResult, self: ActionRecord, cpu: ActionRecord): string {
  const point = result.awardedTo === 'host' ? 'あなたに1点！' : '相手に1点。';
  switch (result.outcome) {
    case 'hit': return `攻撃成功！ ${point}`;
    case 'guard': return '防御成功！ 得点なし。';
    case 'foul-hit': case 'foul-guard': return `反則！ ${point}`;
    case 'no-point': return self.action === 'defend' && cpu.action === 'defend'
      ? 'ふたりとも防御。得点なし。' : '得点なし。次のジャンケンへ！';
  }
}
