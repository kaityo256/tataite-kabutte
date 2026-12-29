import type { AudioManager } from '../audio/audioManager';
import { ACTION_LIMIT_MS, AIKO_DISPLAY_MS, AUDIO_DURATION_TOLERANCE_MS, CUE_LEAD_MS,
  CUE_MIN_MARGIN_MS, MATCH_START_DELAY_MS, MESSAGE_TIMEOUT_MS, RESULT_ANIMATION_MS } from '../config';
import { ClockEstimator, type ClockEstimate } from '../network/clock';
import { validateGameBody, type GameBody, type GameTransport, type Pair, type RoundReport } from '../network/gameProtocol';
import { otherPlayer, type ActionRecord, type Hand, type PlayerId, type RoundResult, type Target } from '../types';
import { chooseTarget, isHand, judgeActions, judgeRps } from './rules';
import { applyResult, newMatch, type ScoreState } from './score';
import { initialBattle, type BattleState } from './state';
import { initialStatistics, recordAction } from './statistics';

function ensure(value: unknown): asserts value { if (!value) throw new Error('対戦の状態が一致しません。'); }
const samePair = (a: Pair<number>, b: Pair<number>) => a.host === b.host && a.guest === b.guest;
const sameAction = (a: ActionRecord | null, b: ActionRecord | null) => a?.action === b?.action && a?.reactionMs === b?.reactionMs;
const sameResult = (a: RoundResult, b: RoundResult) => a.outcome === b.outcome && a.points === b.points && a.awardedTo === b.awardedTo;
type CueAudio = Pick<AudioManager, 'prepare' | 'playCue' | 'stop' | 'cueDurationMs'>;

export class MultiplayerGame {
  private state = initialBattle();
  private score: ScoreState | null = null;
  private statistics = initialStatistics();
  private active = false;
  private unsubscribe: (() => void) | null = null;
  private generation = 0;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private deadline?: ReturnType<typeof setTimeout>;
  private matchId = 0;
  private roundId = 0;
  private sessionReady = false;
  private matchStarted = false;
  private choices: Pair<Target | null> = { host: null, guest: null };
  private remoteHand: Hand | null = null;
  private remoteAction: ActionRecord | null = null;
  private audioReady = false;
  private remoteDuration: number | null = null;
  private localEnded = false;
  private reportDone = false;
  private pendingReport: RoundReport | null = null;
  private animationDone: Pair<boolean> = { host: false, guest: false };
  private rematchReady: Pair<boolean> = { host: false, guest: false };
  private resumeReady: Pair<boolean> = { host: false, guest: false };
  private resuming = false;
  private pauseId = 0;
  private pauseCounter = 0;
  private cue: { id: number; at: number } | null = null;
  private cueCounter = 0;
  private cueAttempts = 0;
  private clock: ClockEstimate | null = null;
  private estimator: ClockEstimator | null = null;
  private syncing: (() => void) | null = null;
  private pingCounter = 0;
  private ping: { id: number; t0: number } | null = null;
  private samples = 0;

  constructor(private readonly transport: GameTransport, private readonly audio: CueAudio,
    private readonly onChange: (state: BattleState) => void, private readonly now: () => number = () => performance.now()) {}

  get snapshot(): BattleState { return this.state; }
  private get me(): PlayerId { return this.transport.role; }
  private get them(): PlayerId { return otherPlayer(this.me); }
  private pair<T>(mine: T, theirs: T): Pair<T> { return this.me === 'host' ? { host: mine, guest: theirs } : { host: theirs, guest: mine }; }
  private displayPlayer(player: PlayerId | null): PlayerId | null { return player === null ? null : player === this.me ? 'host' : 'guest'; }
  private displayScore(): ScoreState | null {
    if (!this.score || this.me === 'host') return this.score;
    return { ...this.score, points: { host: this.score.points.guest, guest: this.score.points.host },
      wins: { host: this.score.wins.guest, guest: this.score.wins.host }, winner: this.displayPlayer(this.score.winner) };
  }
  private update(patch: Partial<BattleState>): void {
    this.state = { ...this.state, ...patch, score: this.displayScore(), statistics: this.statistics,
      choiceLocked: this.choices[this.me] !== null, rematchLocked: this.rematchReady[this.me],
      resumeLocked: this.resuming || this.resumeReady[this.me] || !this.pauseId,
      phaseStartedAt: patch.phase && patch.phase !== this.state.phase ? this.now() : this.state.phaseStartedAt };
    this.onChange(this.state);
  }
  private later(callback: () => void, delay: number): ReturnType<typeof setTimeout> {
    const generation = this.generation;
    const timer = setTimeout(() => { this.timers.delete(timer); if (this.active && generation === this.generation) callback(); }, delay);
    this.timers.add(timer); return timer;
  }
  private clearDeadline(): void { clearTimeout(this.deadline); if (this.deadline) this.timers.delete(this.deadline); this.deadline = undefined; }
  private waitForResponse(ms = MESSAGE_TIMEOUT_MS): void {
    this.clearDeadline();
    this.deadline = this.later(() => this.fail('対戦相手から応答がありません。接続し直してください。'), ms);
  }
  private invalidate(): void {
    this.generation++;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear(); this.deadline = undefined;
    this.syncing = null; this.ping = null; this.estimator = null;
    this.audio.stop();
  }
  private send(body: GameBody): boolean {
    if (!this.active) return false;
    if (this.transport.send(body)) return true;
    this.fail('対戦相手に送信できません。接続し直してください。'); return false;
  }
  private scope() { return { matchId: this.matchId, roundId: this.roundId }; }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.unsubscribe = this.transport.subscribe((body) => {
      if (!this.active) return;
      try { validateGameBody(body as unknown as Record<string, unknown>, this.them); this.receive(body); }
      catch { this.fail('対戦データの整合性を確認できません。両方の端末で接続し直してください。'); }
    });
    this.update({ phase: 'starting', message: '相手と対戦の準備をしています…' });
    this.waitForResponse(); this.send({ type: 'GAME_READY' });
  }

  private syncThen(done: () => void): void {
    if (this.syncing) return;
    this.syncing = done; this.estimator = new ClockEstimator(); this.samples = 0;
    this.sendPing();
  }
  private sendPing(): void {
    this.ping = { id: ++this.pingCounter, t0: this.now() };
    this.waitForResponse(); this.send({ type: 'SYNC_PING', pingId: this.ping.id, t0: this.ping.t0 });
  }
  private receivePong(body: Extract<GameBody, { type: 'SYNC_PONG' }>): void {
    if (!this.syncing || !this.ping || body.pingId !== this.ping.id) return;
    ensure(body.t0 === this.ping.t0);
    this.estimator!.add(body.t0, body.t1, body.t2, this.now()); this.ping = null;
    if (++this.samples < 5) { this.later(() => this.sendPing(), 40); return; }
    ensure(this.estimator!.best);
    this.clock = this.estimator!.best;
    const done = this.syncing; this.syncing = null; this.clearDeadline();
    if (this.send({ type: 'CLOCK_SYNC', ...this.clock })) done();
  }

  private openChoice(): void {
    this.enterChoice(this.matchId + 1);
    this.send({ type: 'CHOICE_BEGIN', matchId: this.matchId });
  }
  private enterChoice(matchId: number): void {
    this.invalidate(); this.matchId = matchId; this.roundId = 0; this.matchStarted = false;
    this.choices = { host: null, guest: null }; this.rematchReady = { host: false, guest: false };
    this.score = newMatch(3, this.score ?? undefined);
    this.update({ ...initialBattle(), phase: 'choice', message: '3点先取・5点先取を選んでください。小さい方を採用します。' });
  }
  chooseTarget(target: Target): void {
    if (this.state.phase !== 'choice' || this.choices[this.me] !== null || (target !== 3 && target !== 5)) return;
    this.choices[this.me] = target;
    this.update({ message: `${target}点先取を選びました。相手の選択を待っています…` });
    if (this.send({ type: 'MATCH_CHOICE', matchId: this.matchId, target })) this.maybeMatch();
  }
  private maybeMatch(): void {
    if (this.me !== 'host' || this.matchStarted || this.choices.host === null || this.choices.guest === null) return;
    const target = chooseTarget(this.choices.host, this.choices.guest);
    const body: Extract<GameBody, { type: 'MATCH_START' }> = { type: 'MATCH_START', matchId: this.matchId, target, wins: { ...this.score!.wins } };
    this.enterMatch(body);
    this.send(body);
  }
  private enterMatch(body: Extract<GameBody, { type: 'MATCH_START' }>): void {
    ensure(this.choices.host !== null && this.choices.guest !== null && body.target === chooseTarget(this.choices.host, this.choices.guest));
    ensure(this.score && samePair(body.wins, this.score.wins));
    this.matchStarted = true; this.score = newMatch(body.target, this.score);
    this.update({ phase: 'starting', message: `${body.target}点先取で勝負！` });
    if (this.me === 'host') this.later(() => this.hostRound(), MATCH_START_DELAY_MS);
    else this.waitForResponse();
  }
  private hostRound(): void {
    this.enterRound(this.roundId + 1);
    this.send({ type: 'ROUND_BEGIN', ...this.scope() });
  }
  private enterRound(roundId: number): void {
    this.invalidate(); this.roundId = roundId;
    this.remoteHand = null; this.remoteAction = null; this.audioReady = false; this.remoteDuration = null;
    this.localEnded = false; this.reportDone = false; this.pendingReport = null;
    this.animationDone = { host: false, guest: false }; this.resumeReady = { host: false, guest: false };
    this.resuming = false; this.pauseId = 0; this.cue = null; this.cueCounter = this.cueAttempts = 0;
    this.update({ phase: 'hand', round: roundId, hand: null, opponentHand: null, action: null,
      opponentAction: null, actionStartedAt: null, rpsWinner: null, result: null, message: 'グー・チョキ・パーを選んでください。' });
  }
  chooseHand(hand: Hand): void {
    if (this.state.phase !== 'hand' || this.state.hand || !isHand(hand)) return;
    const generation = this.generation;
    this.update({ hand, phase: 'waiting', message: '相手の手と音声の準備を待っています…' });
    if (!this.send({ type: 'HAND_COMMIT', ...this.scope(), hand })) return;
    void this.audio.prepare().then(() => {
      if (!this.active || generation !== this.generation) return;
      const durationMs = this.audio.cueDurationMs;
      ensure(durationMs !== null && durationMs > 0);
      this.audioReady = true;
      if (this.send({ type: 'AUDIO_READY', ...this.scope(), durationMs })) this.maybeCue();
    }).catch(() => { if (this.active && generation === this.generation) this.pause('掛け声を準備できません。「再開する」で再試行してください。'); });
    this.maybeCue();
  }
  private maybeCue(): void {
    if (!this.state.hand || !this.remoteHand || this.state.phase !== 'waiting') return;
    this.waitForResponse();
    if (this.me !== 'host' || !this.audioReady || this.remoteDuration === null || this.cue || this.syncing) return;
    if (Math.abs(this.audio.cueDurationMs! - this.remoteDuration) > AUDIO_DURATION_TOLERANCE_MS) {
      this.pause('掛け声の長さが一致しません。両方の端末でページを更新してください。'); return;
    }
    this.syncThen(() => this.scheduleCue());
  }
  private scheduleCue(): void {
    if (++this.cueAttempts > 3) { this.pause('掛け声の開始を同期できません。「再開する」で再試行してください。'); return; }
    const lead = Math.max(CUE_LEAD_MS, this.clock!.rttMs * 4 + 500) * this.cueAttempts;
    this.cue = { id: ++this.cueCounter, at: this.now() + lead };
    this.update({ message: '掛け声の開始を合わせています…' });
    this.clearDeadline();
    this.deadline = this.later(() => this.retryCue(), lead - CUE_MIN_MARGIN_MS);
    this.send({ type: 'CUE_SCHEDULE', ...this.scope(), cueId: this.cue.id, startAt: this.cue.at });
  }
  private retryCue(): void {
    if (!this.cue || this.state.phase !== 'waiting') return;
    const cueId = this.cue.id; this.cue = null; this.clearDeadline();
    if (this.send({ type: 'CUE_CANCEL', ...this.scope(), cueId })) this.scheduleCue();
  }
  private startCue(localStartAt: number): void {
    this.clearDeadline();
    const generation = this.generation;
    this.update({ phase: 'cue', message: 'たたいてかぶってジャンケンポン！' });
    this.waitForResponse(Math.max(0, localStartAt - this.now()) + this.audio.cueDurationMs! + ACTION_LIMIT_MS + MESSAGE_TIMEOUT_MS);
    void this.audio.playCue(localStartAt).then((result) => {
      if (!this.active || generation !== this.generation || this.state.phase !== 'cue') return;
      if (result === 'ended') this.reveal();
      else this.pause('音声が中断されました。このラウンドをやり直します。');
    }).catch(() => { if (this.active && generation === this.generation) this.pause('音声を再生できません。「再開する」で再試行してください。'); });
  }
  private reveal(): void {
    this.localEnded = true;
    const rps = judgeRps(this.state.hand!, this.remoteHand!);
    if (rps === 0) {
      this.update({ opponentHand: this.remoteHand, rpsWinner: null });
      if (this.me === 'host') this.settle();
      else {
        this.update({ phase: 'waiting', message: 'あいこ！ 判定を確認しています…' });
        if (this.pendingReport) this.acceptReport(this.pendingReport); else this.waitForResponse();
      }
      return;
    }
    this.update({ phase: 'action', opponentHand: this.remoteHand, rpsWinner: rps === 1 ? 'host' : 'guest',
      actionStartedAt: this.now(), message: rps === 1 ? 'ジャンケンに勝った！ 攻撃？ 防御？' : 'ジャンケンに負けた！ 攻撃？ 防御？' });
    this.waitForResponse(ACTION_LIMIT_MS + MESSAGE_TIMEOUT_MS);
    this.later(() => { if (this.state.phase === 'action' && !this.state.action) this.commitAction({ action: 'none', reactionMs: null }); }, ACTION_LIMIT_MS);
    this.settle();
  }
  act(action: 'attack' | 'defend'): boolean {
    if (this.state.phase !== 'action' || this.state.action || (action !== 'attack' && action !== 'defend')) return false;
    const reactionMs = this.now() - this.state.actionStartedAt!;
    if (reactionMs < 0) return false;
    if (reactionMs >= ACTION_LIMIT_MS) { this.commitAction({ action: 'none', reactionMs: null }); return false; }
    this.commitAction({ action, reactionMs }); return true;
  }
  private commitAction(record: ActionRecord): void {
    if (this.state.action) return;
    this.update({ action: record, message: '行動を確定しました。相手の行動・判定を待っています…' });
    if (this.send({ type: 'ACTION', ...this.scope(), record })) this.settle();
  }
  private settle(): void {
    if (this.me !== 'host' || !this.localEnded || this.reportDone || this.state.phase === 'paused') return;
    const hands = this.pair(this.state.hand!, this.remoteHand!);
    const rps = judgeRps(hands.host, hands.guest);
    if (rps !== 0 && (!this.state.action || !this.remoteAction)) return;
    const actions = rps === 0 ? null : this.pair(this.state.action!, this.remoteAction!);
    const winner: PlayerId = rps === 1 ? 'host' : 'guest';
    const result = actions ? judgeActions(winner, actions[winner], actions[otherPlayer(winner)]) : null;
    if (result) {
      this.score = applyResult(this.score!, `${this.matchId}:${this.roundId}`, result);
      this.statistics = recordAction(this.statistics, winner === this.me, actions![this.me]);
    }
    const report: RoundReport = { type: 'ROUND_RESULT', ...this.scope(), hands, actions, result,
      points: { ...this.score!.points }, wins: { ...this.score!.wins } };
    this.reportDone = true;
    if (this.send(report)) this.animate(report);
  }
  private acceptReport(body: RoundReport): void {
    if (this.reportDone) return;
    ensure(body.hands[this.me] === this.state.hand && body.hands[this.them] === this.remoteHand);
    if (!this.localEnded && this.state.phase === 'cue') { this.pendingReport = body; return; }
    const rps = judgeRps(body.hands.host, body.hands.guest);
    let expected = this.score!;
    if (rps === 0) ensure(body.result === null && body.actions === null);
    else {
      ensure(body.actions && body.result && this.state.action && this.remoteAction);
      ensure(sameAction(body.actions[this.me], this.state.action) && sameAction(body.actions[this.them], this.remoteAction));
      const winner = rps === 1 ? 'host' : 'guest';
      const result = judgeActions(winner, body.actions[winner], body.actions[otherPlayer(winner)]);
      ensure(sameResult(body.result, result));
      expected = applyResult(expected, `${this.matchId}:${this.roundId}`, result);
    }
    ensure(samePair(expected.points, body.points) && samePair(expected.wins, body.wins));
    if (rps !== 0) this.statistics = recordAction(this.statistics, (rps === 1 ? 'host' : 'guest') === this.me, body.actions![this.me]);
    this.score = expected; this.reportDone = true; this.pendingReport = null;
    if (this.state.phase === 'paused') this.update({}); else { ensure(this.localEnded); this.animate(body); }
  }
  private animate(body: RoundReport): void {
    this.clearDeadline();
    const result = body.result ? { ...body.result, awardedTo: this.displayPlayer(body.result.awardedTo) } : null;
    const who = result?.awardedTo === 'host' ? 'あなたに1点！' : '相手に1点。';
    const message = !result ? 'あいこ！ もう一度。' : result.outcome.startsWith('foul') ? `反則！ ${who}`
      : result.outcome === 'hit' ? `攻撃成功！ ${who}` : result.outcome === 'guard' ? '防御成功！ 得点なし。' : '得点なし。次のジャンケンへ！';
    this.update({ phase: result ? 'result' : 'tie', result, message,
      opponentAction: body.actions?.[this.them] ?? null });
    this.waitForResponse((result ? RESULT_ANIMATION_MS : AIKO_DISPLAY_MS) + MESSAGE_TIMEOUT_MS);
    this.later(() => {
      this.animationDone[this.me] = true;
      if (this.send({ type: 'ANIMATION_DONE', ...this.scope() })) this.afterAnimation();
    }, result ? RESULT_ANIMATION_MS : AIKO_DISPLAY_MS);
  }
  private afterAnimation(): void {
    if (this.me !== 'host' || !this.animationDone.host || !this.animationDone.guest) return;
    if (this.score!.winner) this.finishMatch(); else this.hostRound();
  }
  private finishMatch(): void {
    const body: Extract<GameBody, { type: 'MATCH_RESULT' }> = { type: 'MATCH_RESULT', matchId: this.matchId,
      winner: this.score!.winner!, points: { ...this.score!.points }, wins: { ...this.score!.wins } };
    this.showFinished(); this.send(body);
  }
  private showFinished(): void {
    this.invalidate();
    this.update({ phase: 'finished', message: this.score!.winner === this.me ? 'あなたのかち！' : 'あなたのまけ！' });
  }
  rematch(): void {
    if (this.state.phase !== 'finished' || this.rematchReady[this.me]) return;
    this.rematchReady[this.me] = true;
    this.update({ message: 'もういちど遊ぶ準備ができました。相手を待っています…' });
    if (this.send({ type: 'REMATCH_READY', matchId: this.matchId })) this.maybeRematch();
  }
  private maybeRematch(): void { if (this.me === 'host' && this.rematchReady.host && this.rematchReady.guest) this.openChoice(); }

  pause(message = '中断しました。両方の端末で「再開する」を押してください。'): void {
    if (!this.active || !this.matchId || ['inactive', 'choice', 'finished', 'paused', 'error'].includes(this.state.phase)) return;
    if (this.me === 'host') this.hostPause(message);
    else {
      this.invalidate(); this.pauseId = 0;
      this.update({ phase: 'paused', actionStartedAt: null, message });
      this.waitForResponse(); this.send({ type: 'PAUSE_REQUEST', ...this.scope() });
    }
  }
  private hostPause(message = '相手が対戦を中断しました。両方の端末で「再開する」を押してください。'): void {
    if (this.state.phase === 'paused' && this.pauseId) { this.send({ type: 'PAUSE', ...this.scope(), pauseId: this.pauseId }); return; }
    this.invalidate(); this.pauseId = ++this.pauseCounter;
    this.resumeReady = { host: false, guest: false }; this.resuming = false;
    this.rematchReady = { host: false, guest: false };
    this.update({ phase: 'paused', actionStartedAt: null, message });
    this.send({ type: 'PAUSE', ...this.scope(), pauseId: this.pauseId });
  }
  resume(): void {
    if (this.state.phase !== 'paused' || !this.pauseId || this.resuming || this.resumeReady[this.me]) return;
    const generation = this.generation;
    this.resuming = true; this.update({ message: '音声を準備しています…' });
    void this.audio.prepare().then(() => {
      if (!this.active || generation !== this.generation) return;
      this.resuming = false; this.resumeReady[this.me] = true;
      this.update({ message: '相手の再開確認を待っています…' });
      if (this.send({ type: 'RESUME_READY', matchId: this.matchId, pauseId: this.pauseId })) this.maybeResume();
    }).catch(() => {
      if (this.active && generation === this.generation) { this.resuming = false; this.update({ message: '音声を準備できません。「再開する」で再試行してください。' }); }
    });
  }
  private maybeResume(): void {
    if (this.me !== 'host' || !this.resumeReady.host || !this.resumeReady.guest) return;
    if (this.score?.winner) this.finishMatch(); else this.hostRound();
  }

  private receive(body: GameBody): void {
    switch (body.type) {
      case 'GAME_READY':
        if (!this.sessionReady) {
          this.sessionReady = true;
          if (this.me === 'host') this.syncThen(() => this.openChoice());
        }
        return;
      case 'SYNC_PING': {
        const t1 = this.now(); this.send({ type: 'SYNC_PONG', pingId: body.pingId, t0: body.t0, t1, t2: this.now() }); return;
      }
      case 'SYNC_PONG': this.receivePong(body); return;
      case 'CLOCK_SYNC': this.clock = { offsetMs: body.offsetMs, rttMs: body.rttMs }; return;
      case 'CHOICE_BEGIN':
        if (body.matchId <= this.matchId) return;
        ensure(body.matchId === this.matchId + 1 && (this.matchId === 0 || this.state.phase === 'finished' && this.rematchReady.host && this.rematchReady.guest));
        this.enterChoice(body.matchId); return;
    }
    if (body.matchId < this.matchId) return;
    ensure(body.matchId === this.matchId);
    if ('roundId' in body && body.type !== 'ROUND_BEGIN') { if (body.roundId < this.roundId) return; ensure(body.roundId === this.roundId); }
    switch (body.type) {
      case 'MATCH_CHOICE':
        if (this.state.phase !== 'choice' || this.choices[this.them] !== null) return;
        this.choices[this.them] = body.target; this.maybeMatch(); break;
      case 'MATCH_START': if (!this.matchStarted) { ensure(this.state.phase === 'choice'); this.enterMatch(body); } break;
      case 'ROUND_BEGIN':
        if (body.roundId <= this.roundId) return;
        ensure(body.roundId === this.roundId + 1 && this.matchStarted && ['starting', 'result', 'tie', 'paused'].includes(this.state.phase));
        if (this.state.phase === 'paused' && !this.pauseId) {
          // 自分の中断通知と相手の次ラウンド開始が行き違った場合、新しい範囲で中断を再通知。
          this.roundId = body.roundId;
          this.update({ round: body.roundId, hand: null, opponentHand: null, action: null, opponentAction: null, result: null, rpsWinner: null });
          this.waitForResponse(); this.send({ type: 'PAUSE_REQUEST', ...this.scope() });
          break;
        }
        if (this.state.phase === 'paused') ensure(this.resumeReady.host && this.resumeReady.guest);
        this.enterRound(body.roundId); break;
      case 'HAND_COMMIT':
        if (!['hand', 'waiting'].includes(this.state.phase) || this.remoteHand) return;
        this.remoteHand = body.hand; this.maybeCue(); break;
      case 'AUDIO_READY':
        if (!['hand', 'waiting'].includes(this.state.phase) || this.remoteDuration !== null) return;
        this.remoteDuration = body.durationMs; this.maybeCue(); break;
      case 'CUE_SCHEDULE': {
        if (!['hand', 'waiting'].includes(this.state.phase) || this.cue && body.cueId <= this.cue.id) return;
        const accepted = !!this.clock && this.audioReady && !!this.state.hand && !!this.remoteHand && this.remoteDuration !== null &&
          body.startAt + this.clock.offsetMs - this.now() >= CUE_MIN_MARGIN_MS;
        if (accepted) { this.cue = { id: body.cueId, at: body.startAt }; this.waitForResponse(body.startAt + this.clock!.offsetMs - this.now() + this.audio.cueDurationMs! + ACTION_LIMIT_MS + MESSAGE_TIMEOUT_MS); }
        this.send({ type: 'CUE_ACK', ...this.scope(), cueId: body.cueId, accepted }); break;
      }
      case 'CUE_ACK':
        if (!this.cue || body.cueId !== this.cue.id || this.state.phase !== 'waiting') return;
        if (!body.accepted || this.cue.at - this.now() < CUE_MIN_MARGIN_MS) this.retryCue();
        else { const cue = this.cue; this.clearDeadline(); if (this.send({ type: 'CUE_START', ...this.scope(), cueId: cue.id })) this.startCue(cue.at); }
        break;
      case 'CUE_CANCEL':
        if (this.cue?.id === body.cueId && this.state.phase === 'waiting') { this.cue = null; this.clearDeadline(); this.waitForResponse(); }
        break;
      case 'CUE_START':
        if (!this.cue || this.cue.id !== body.cueId || this.state.phase !== 'waiting') return;
        if (this.cue.at + this.clock!.offsetMs - this.now() < CUE_MIN_MARGIN_MS / 2) this.pause('音声の開始に間に合いませんでした。再開してやり直してください。');
        else this.startCue(this.cue.at + this.clock!.offsetMs);
        break;
      case 'ACTION':
        if (!['cue', 'action', 'paused'].includes(this.state.phase) || this.remoteAction) return;
        ensure(this.state.hand && this.remoteHand && this.state.hand !== this.remoteHand);
        this.remoteAction = body.record; this.settle(); break;
      case 'ROUND_RESULT': this.acceptReport(body); break;
      case 'ANIMATION_DONE':
        if (!['tie', 'result'].includes(this.state.phase) || this.animationDone[this.them]) return;
        this.animationDone[this.them] = true; this.afterAnimation(); break;
      case 'MATCH_RESULT':
        ensure(this.score && body.winner === this.score.winner && samePair(body.points, this.score.points) && samePair(body.wins, this.score.wins));
        if (this.state.phase !== 'finished') this.showFinished(); break;
      case 'REMATCH_READY':
        if (this.state.phase === 'finished') { this.rematchReady[this.them] = true; this.maybeRematch(); } break;
      case 'PAUSE_REQUEST': if (this.me === 'host' && this.state.phase !== 'choice') this.hostPause(); break;
      case 'PAUSE':
        if (body.pauseId < this.pauseId || body.pauseId === this.pauseId && this.state.phase === 'paused') return;
        this.invalidate(); this.pauseId = body.pauseId; this.resumeReady = { host: false, guest: false }; this.resuming = false;
        this.rematchReady = { host: false, guest: false };
        this.update({ phase: 'paused', actionStartedAt: null, message: '対戦を中断しました。両方の端末で「再開する」を押してください。' }); break;
      case 'RESUME_READY':
        if (this.state.phase === 'paused' && body.pauseId === this.pauseId) { this.resumeReady[this.them] = true; this.maybeResume(); } break;
    }
  }

  end(): void {
    this.active = false; this.invalidate(); this.unsubscribe?.(); this.unsubscribe = null;
    this.matchId = this.roundId = 0; this.sessionReady = this.matchStarted = false;
    this.choices = { host: null, guest: null };
    this.remoteHand = null; this.remoteAction = null; this.remoteDuration = null;
    this.audioReady = this.localEnded = this.reportDone = this.resuming = false;
    this.pendingReport = null; this.cue = null; this.clock = null;
    this.animationDone = { host: false, guest: false }; this.rematchReady = { host: false, guest: false }; this.resumeReady = { host: false, guest: false };
    this.pauseId = this.pauseCounter = this.cueCounter = this.cueAttempts = 0;
    this.score = null; this.statistics = initialStatistics(); this.state = initialBattle(); this.onChange(this.state);
  }
  private fail(message: string): void { this.end(); this.transport.disconnect(message); }
}
