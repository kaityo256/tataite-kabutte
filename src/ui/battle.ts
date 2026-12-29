import { ACTION_LIMIT_MS } from '../config';
import type { AudioManager } from '../audio/audioManager';
import { BattleSounds } from '../audio/battleSounds';
import { TestPlay } from '../game/testPlay';
import { CPU_PROFILES, isCpuDifficulty } from '../game/cpu';
import { summarizeStatistics } from '../game/statistics';
import { MultiplayerGame } from '../game/multiplayer';
import type { BattleController, BattleState } from '../game/state';
import type { GameTransport } from '../network/gameProtocol';
import { BattleRenderer } from '../animation/battleRenderer';
import type { ActionRecord, Hand } from '../types';

const hands: Record<Hand, { icon: string; label: string }> = {
  rock: { icon: '✊', label: 'グー' }, scissors: { icon: '✌️', label: 'チョキ' }, paper: { icon: '✋', label: 'パー' },
};
const actionText = (action: ActionRecord | null) => action
  ? `${{ attack: '攻撃', defend: '防御', none: '何もしない' }[action.action]}${action.reactionMs === null ? '' : ` (${Math.round(action.reactionMs)}ms)`}` : '—';

export class BattleView {
  private game: BattleController;
  private renderer: BattleRenderer;
  private raf = 0;
  private opened = false;
  private lastPhase = '';
  private sounds: BattleSounds;

  constructor(private readonly panel: HTMLElement, private readonly audio: AudioManager, onExit: () => void, private readonly transport?: GameTransport) {
    this.sounds = new BattleSounds(audio);
    panel.innerHTML = `
      <h2 id="test-heading">${transport ? '二人対戦' : 'ひとりで遊ぶ'}</h2>
      <p id="test-note" class="test-note"></p>
      <div id="test-scoreboard" class="test-scoreboard">
        <div><span id="test-opponent-name">${transport ? '相手' : 'CPU'}</span><span id="test-cpu-hand" class="hand-display"><span class="hand-symbol" aria-hidden="true">？</span><span class="hand-name">未公開</span></span><span class="point-display"><strong id="test-cpu-score">0</strong>点</span></div>
        <div class="test-target"><span id="test-target">3点先取</span><small id="test-round"></small></div>
        <div><span>あなた</span><span id="test-self-hand" class="hand-display"><span class="hand-symbol" aria-hidden="true">？</span><span class="hand-name">未選択</span></span><span class="point-display"><strong id="test-self-score">0</strong>点</span></div>
      </div>
      <canvas id="test-canvas" aria-label="左が相手、右があなたの棒人間"></canvas>
      <p id="test-message" role="status" aria-live="polite"></p>
      ${transport ? '' : `<div id="test-difficulty" class="test-buttons cpu-difficulties" aria-label="相手のつよさ">
        ${Object.entries(CPU_PROFILES).map(([difficulty, profile]) => `<button data-difficulty="${difficulty}">${profile.label}</button>`).join('')}
      </div>`}
      <div id="test-controls" class="battle-controls">
        <div id="test-choice" class="test-buttons battle-control-panel"><button data-target="3">3回勝負</button><button data-target="5">5回勝負</button></div>
        <div id="test-hands" class="test-buttons battle-control-panel" inert aria-hidden="true"><button data-hand="rock"><span class="hand-choice-symbol" aria-hidden="true">✊</span><span>グー</span></button><button data-hand="scissors"><span class="hand-choice-symbol" aria-hidden="true">✌️</span><span>チョキ</span></button><button data-hand="paper"><span class="hand-choice-symbol" aria-hidden="true">✋</span><span>パー</span></button></div>
        <div id="test-action-area" class="battle-control-panel" inert aria-hidden="true">
          <progress id="test-time" max="${ACTION_LIMIT_MS}" value="${ACTION_LIMIT_MS}" aria-label="行動の残り時間"></progress>
          <div class="test-buttons"><button id="test-attack" class="attack-button">攻撃</button><button id="test-defend" class="defend-button">防御</button></div>
        </div>
        <div id="test-feedback" class="battle-control-panel" inert aria-hidden="true">
          <div id="test-details" class="test-details" hidden><p id="test-cpu-action"></p><p id="test-self-action"></p></div>
          <button id="test-resume" hidden>再開する</button>
          <button id="test-rematch" class="primary" hidden>もういちど</button>
        </div>
      </div>
      <p id="test-record" class="hint"></p>
      <p id="test-statistics" class="hint action-statistics" aria-label="自分の通算成績">
        <span>正解行動率 <strong id="test-accuracy">—</strong></span>
        <span>平均反応速度 <strong id="test-average-reaction">—</strong></span>
      </p>
      <button id="test-quit" class="text-button">タイトルへ戻る</button>`;
    this.renderer = new BattleRenderer(this.element<HTMLCanvasElement>('#test-canvas'));
    this.game = transport ? new MultiplayerGame(transport, audio, (state) => this.render(state)) : new TestPlay(audio, (state) => this.render(state));
    panel.querySelectorAll<HTMLButtonElement>('[data-difficulty]').forEach((button) => {
      button.addEventListener('click', () => {
        const difficulty = button.dataset.difficulty;
        if (this.game instanceof TestPlay && isCpuDifficulty(difficulty)) {
          void audio.playEffect('select');
          this.game.chooseDifficulty(difficulty);
        }
      });
    });
    panel.querySelectorAll<HTMLButtonElement>('[data-target]').forEach((button) => {
      button.addEventListener('click', () => {
        void audio.playEffect('select');
        this.game.chooseTarget(Number(button.dataset.target) as 3 | 5);
      });
    });
    panel.querySelectorAll<HTMLButtonElement>('[data-hand]').forEach((button) => {
      button.addEventListener('click', () => {
        void audio.playEffect('select');
        this.game.chooseHand(button.dataset.hand as Hand);
      });
    });
    for (const action of ['attack', 'defend'] as const) {
      const button = this.element<HTMLButtonElement>(`#test-${action}`);
      button.addEventListener('pointerdown', (event) => {
        if (event.isPrimary && event.button === 0) { event.preventDefault(); this.game.act(action); }
      });
      button.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault(); if (!event.repeat) this.game.act(action);
        }
      });
      // スクリーンリーダー等のclickとpointerdownを同じ確定関数へ通す。
      button.addEventListener('click', (event) => { if (event.detail === 0) this.game.act(action); });
    }
    this.element('#test-resume').addEventListener('click', () => this.game.resume());
    this.element('#test-rematch').addEventListener('click', () => this.game.rematch());
    this.element('#test-quit').addEventListener('click', () => { this.close(); onExit(); });
  }

  private element<T extends HTMLElement = HTMLElement>(selector: string): T { return this.panel.querySelector<T>(selector)!; }

  private showControls(selector: string, visible: boolean): void {
    const controls = this.element(selector);
    // レイアウトには残し、非表示中のクリック・キーボード・読み上げを無効にする。
    controls.inert = !visible;
    controls.setAttribute('aria-hidden', String(!visible));
  }

  open(): void {
    void this.audio.prepareEffects();
    this.opened = true;
    this.lastPhase = '';
    this.game.start();
    const frame = () => {
      if (!this.opened) return;
      const state = this.game.snapshot;
      const now = performance.now();
      this.renderer.draw(state, now);
      this.element<HTMLProgressElement>('#test-time').value = state.actionStartedAt === null
        ? ACTION_LIMIT_MS : Math.max(0, ACTION_LIMIT_MS - (now - state.actionStartedAt));
      this.raf = requestAnimationFrame(frame);
    };
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(frame);
  }

  close(): void {
    this.opened = false;
    cancelAnimationFrame(this.raf);
    this.game.end();
  }

  pause(message?: string): void { this.game.pause(message); }

  private render(state: BattleState): void {
    this.sounds.update(state);
    this.panel.dataset.phase = state.phase;
    const choice = state.phase === 'choice';
    const difficulty = state.phase === 'difficulty';
    const profile = state.cpuDifficulty ? CPU_PROFILES[state.cpuDifficulty] : null;
    const finished = state.phase === 'finished';
    const stopped = state.phase === 'paused' || state.phase === 'error';
    this.element('#test-heading').textContent = finished ? state.score?.winner === 'host' ? 'あなたのかち！' : 'あなたのまけ！' : this.transport ? '二人対戦' : 'ひとりで遊ぶ';
    this.element('#test-note').textContent = this.transport ? '相手と手を選び、掛け声が終わったら攻撃・防御！'
      : !difficulty && profile ? `${profile.label}：${profile.description}` : 'CPUと対戦します。相手のつよさは3種類。';
    this.element('#test-opponent-name').textContent = this.transport ? '相手' : profile?.label ?? 'CPU';
    if (!this.transport) this.element('#test-difficulty').hidden = !difficulty;
    this.element('#test-controls').hidden = difficulty;
    this.element('#test-message').textContent = state.message;
    this.element('#test-message').classList.toggle('foul', state.phase === 'result' && state.result?.outcome.startsWith('foul') === true);
    this.element('#test-scoreboard').hidden = choice || difficulty;
    this.showControls('#test-choice', choice);
    this.panel.querySelectorAll<HTMLButtonElement>('[data-target]').forEach((button) => { button.disabled = state.choiceLocked ?? false; });
    this.showControls('#test-hands', ['hand', 'waiting', 'cue'].includes(state.phase));
    this.panel.querySelectorAll<HTMLButtonElement>('[data-hand]').forEach((button) => { button.disabled = state.phase !== 'hand' || state.hand !== null; });
    this.showControls('#test-action-area', state.phase === 'action');
    this.showControls('#test-feedback', ['result', 'finished', 'paused', 'error'].includes(state.phase));
    for (const action of ['attack', 'defend']) this.element<HTMLButtonElement>(`#test-${action}`).disabled = state.phase !== 'action' || state.action !== null;
    this.element('#test-details').hidden = !['result', 'finished'].includes(state.phase);
    this.element('#test-cpu-action').textContent = `相手：${actionText(state.opponentAction)}`;
    this.element('#test-self-action').textContent = `自分：${actionText(state.action)}`;
    this.element('#test-resume').hidden = !stopped;
    this.element<HTMLButtonElement>('#test-resume').disabled = state.resumeLocked ?? false;
    this.element('#test-rematch').hidden = !finished;
    this.element('#test-quit').textContent = this.transport ? finished ? 'おわる' : '対戦を終了する' : 'タイトルへ戻る';
    this.element<HTMLButtonElement>('#test-rematch').disabled = state.rematchLocked ?? false;
    this.element('#test-record').textContent = state.score ? `${this.transport ? '対戦' : 'ひとりで遊ぶ'}通算：${state.score.wins.host}勝${state.score.wins.guest}敗` : difficulty ? '' : '3回勝負＝3点先取 ／ 5回勝負＝5点先取';
    const statistics = summarizeStatistics(state.statistics);
    this.element('#test-accuracy').textContent = statistics.accuracy === null ? '—' : `${statistics.accuracy.toFixed(1)}%`;
    this.element('#test-average-reaction').textContent = statistics.averageReactionMs === null ? '—' : `${Math.round(statistics.averageReactionMs)}ms`;
    this.element('#test-cpu-score').textContent = String(state.score?.points.guest ?? 0);
    this.element('#test-self-score').textContent = String(state.score?.points.host ?? 0);
    this.element('#test-target').textContent = `${state.score?.target ?? 3}点先取`;
    this.element('#test-round').textContent = state.round ? `${state.round}ラウンド目` : '';
    for (const [selector, hand, empty] of [
      ['#test-cpu-hand', state.opponentHand, '未公開'], ['#test-self-hand', state.hand, '未選択'],
    ] as const) {
      const display = this.element(selector);
      display.querySelector('.hand-symbol')!.textContent = hand ? hands[hand].icon : '？';
      display.querySelector('.hand-name')!.textContent = hand ? hands[hand].label : empty;
    }
    if (this.opened && state.phase !== this.lastPhase) {
      const selector = difficulty ? '[data-difficulty]' : choice ? '[data-target]' : state.phase === 'hand' ? '[data-hand]'
        : state.phase === 'action' ? '#test-attack' : finished ? '#test-rematch' : stopped ? '#test-resume' : null;
      if (selector) this.element(selector).focus({ preventScroll: true });
    }
    this.lastPhase = state.phase;
  }
}
