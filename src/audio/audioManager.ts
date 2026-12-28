import { AUDIO_LOAD_TIMEOUT_MS, AUDIO_RESUME_TIMEOUT_MS } from '../config';

export type AudioState = 'idle' | 'loading' | 'ready' | 'playing' | 'error';
export type PlaybackResult = 'ended' | 'stopped';
export const EFFECT_NAMES = ['select', 'connected', 'hammer', 'guard', 'foul', 'point'] as const;
export type SoundEffect = typeof EFFECT_NAMES[number];

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

/** 掛け声と効果音を同じ音量で管理。効果音の失敗は対戦を中断しない。 */
export class AudioManager {
  private context: AudioContext | null = null;
  private gain: GainNode | null = null;
  private buffer: AudioBuffer | null = null;
  private loading: Promise<void> | null = null;
  private loadAbort: AbortController | null = null;
  private generation = 0;
  private pending = false;
  private volume = 0.8;
  private active: { source: AudioBufferSourceNode; finish: (result: PlaybackResult) => void } | null = null;
  private effects = new Map<SoundEffect, AudioBuffer>();
  private effectLoads = new Map<SoundEffect, Promise<AudioBuffer | null>>();
  private effectAborts = new Set<AbortController>();
  private effectSources = new Set<AudioBufferSourceNode>();
  private effectGeneration = 0;

  constructor(
    private readonly baseUrl: string,
    private readonly onState: (state: AudioState) => void = () => {},
    private readonly onInterrupted: () => void = () => {},
  ) {}

  get cueDurationMs(): number | null { return this.buffer ? this.buffer.duration * 1000 : null; }

  private getContext(): AudioContext {
    if (this.context?.state === 'closed') this.dispose();
    if (!this.context) {
      if (typeof AudioContext === 'undefined') throw new Error('このブラウザは音声再生に対応していません。');
      const context = new AudioContext();
      this.context = context;
      this.gain = context.createGain();
      this.gain.gain.value = this.volume;
      this.gain.connect(context.destination);
      context.onstatechange = () => {
        if (this.context === context && context.state !== 'running') this.stopEffects();
        if (this.context === context && context.state !== 'running' && (this.active || this.pending)) {
          this.stop();
          this.onInterrupted();
        }
      };
    }
    return this.context;
  }

  /** QR操作や対戦開始のユーザー操作内で呼び、効果音を先読みする。 */
  async prepareEffects(): Promise<void> {
    try {
      const context = this.getContext();
      const resumed = context.state === 'running' ? Promise.resolve() : context.resume();
      await Promise.all([
        withTimeout(resumed, AUDIO_RESUME_TIMEOUT_MS, '効果音を有効にできません。'),
        ...EFFECT_NAMES.map((name) => this.loadEffect(context, name)),
      ]);
    } catch { /* 次のユーザー操作で再試行する。掛け声の準備とは独立。 */ }
  }

  private loadEffect(context: AudioContext, name: SoundEffect): Promise<AudioBuffer | null> {
    const cached = this.effects.get(name);
    if (cached) return Promise.resolve(cached);
    const pending = this.effectLoads.get(name);
    if (pending) return pending;
    const abort = new AbortController();
    this.effectAborts.add(abort);
    const work = (async () => {
      for (const extension of ['ogg', 'wav']) {
        try {
          const response = await fetch(`${this.baseUrl}assets/audio/se/${name}.${extension}`, { signal: abort.signal });
          if (!response.ok) throw new Error('効果音を取得できません。');
          const buffer = await context.decodeAudioData(await response.arrayBuffer());
          if (abort.signal.aborted || context !== this.context) return null;
          if (!Number.isFinite(buffer.duration) || buffer.duration <= 0) continue;
          this.effects.set(name, buffer);
          return buffer;
        } catch {
          if (abort.signal.aborted || context !== this.context) return null;
        }
      }
      return null;
    })();
    const aborted = new Promise<null>((resolve) => {
      abort.signal.addEventListener('abort', () => resolve(null), { once: true });
    });
    const loading = withTimeout(Promise.race([work, aborted]), AUDIO_LOAD_TIMEOUT_MS, '効果音の読み込みが時間切れです。')
      .catch(() => null).finally(() => {
        abort.abort();
        this.effectAborts.delete(abort);
        if (this.effectLoads.get(name) === loading) this.effectLoads.delete(name);
      });
    this.effectLoads.set(name, loading);
    return loading;
  }

  /** 掛け声を止めずに再生。中断後に遅れて読み込まれた音は鳴らさない。 */
  async playEffect(name: SoundEffect, delayMs = 0): Promise<boolean> {
    const generation = this.effectGeneration;
    try {
      const context = this.getContext();
      const resumed = context.state === 'running' ? Promise.resolve() : context.resume();
      const [buffer] = await Promise.all([
        this.loadEffect(context, name),
        withTimeout(resumed, AUDIO_RESUME_TIMEOUT_MS, '効果音を有効にできません。'),
      ]);
      if (!buffer || generation !== this.effectGeneration || context !== this.context || context.state !== 'running') return false;
      if (!Number.isFinite(delayMs) || delayMs < 0) return false;
      if (this.effectSources.size >= 4) {
        const oldest = this.effectSources.values().next().value!;
        oldest.onended = null; oldest.stop(); oldest.disconnect(); this.effectSources.delete(oldest);
      }
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(this.gain!);
      source.onended = () => { this.effectSources.delete(source); source.disconnect(); };
      this.effectSources.add(source);
      try { source.start(context.currentTime + delayMs / 1000); }
      catch { source.onended = null; source.disconnect(); this.effectSources.delete(source); return false; }
      return true;
    } catch { return false; }
  }

  stopEffects(): void {
    this.effectGeneration++;
    for (const source of this.effectSources) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    this.effectSources.clear();
  }

  /** ユーザー操作から、最初のawaitより前にresumeを呼ぶ。 */
  async prepare(): Promise<void> {
    const context = this.getContext();
    const resumed = context.state === 'running' ? Promise.resolve() : context.resume().catch(() => {
      throw new Error('音声を有効にできません。もう一度ボタンを押してください。');
    });
    await Promise.all([
      withTimeout(resumed, AUDIO_RESUME_TIMEOUT_MS, '音声を有効にできません。もう一度ボタンを押してください。'),
      this.loadCue(context),
    ]);
    if (context !== this.context || context.state !== 'running') throw new Error('音声再生が中断されました。もう一度お試しください。');
  }

  private loadCue(context: AudioContext): Promise<void> {
    if (this.buffer) return Promise.resolve();
    if (this.loading) return this.loading;
    this.onState('loading');
    const abort = new AbortController();
    this.loadAbort = abort;
    const work = (async () => {
      for (const extension of ['ogg', 'wav']) {
        try {
          const response = await fetch(`${this.baseUrl}assets/audio/voice/janken.${extension}`, { signal: abort.signal });
          if (!response.ok) throw new Error('音声ファイルを取得できません。');
          const buffer = await context.decodeAudioData(await response.arrayBuffer());
          if (abort.signal.aborted || context !== this.context) throw new Error('音声の読み込みを中止しました。');
          if (!Number.isFinite(buffer.duration) || buffer.duration <= 0) throw new Error('音声ファイルが空です。');
          this.buffer = buffer;
          this.onState('ready');
          return;
        } catch {
          if (abort.signal.aborted || context !== this.context) throw new Error('音声の読み込みを中止しました。');
          // Oggの取得・デコードに失敗した場合はPCM WAVへフォールバックする。
        }
      }
      throw new Error('掛け声を読み込めません。通信環境と音声ファイルを確認して再試行してください。');
    })();
    const aborted = new Promise<never>((_, reject) => {
      abort.signal.addEventListener('abort', () => reject(new Error('音声の読み込みを中止しました。')), { once: true });
    });
    const loading = withTimeout(Promise.race([work, aborted]), AUDIO_LOAD_TIMEOUT_MS, '音声の読み込みが時間切れになりました。再試行してください。')
      .finally(() => {
        abort.abort();
        if (this.loading === loading) { this.loading = null; this.loadAbort = null; }
      });
    this.loading = loading;
    return loading;
  }

  /** 省略時は直ちに再生。将来の同期再生ではローカルperformance.now()上の開始時刻を渡す。 */
  async playCue(startAtMs?: number): Promise<PlaybackResult> {
    if (this.context?.state === 'closed') this.dispose();
    this.stop();
    const generation = this.generation;
    this.pending = true;
    try {
      await this.prepare();
      if (generation !== this.generation) return 'stopped';
      const context = this.context!;
      const delay = startAtMs === undefined ? 0 : (startAtMs - performance.now()) / 1000;
      if (!Number.isFinite(delay) || delay < 0) throw new Error('音声の再生予定時刻に間に合いません。再度予約してください。');
      const source = context.createBufferSource();
      source.buffer = this.buffer;
      source.connect(this.gain!);
      return await new Promise<PlaybackResult>((resolve, reject) => {
        let finished = false;
        const finish = (result: PlaybackResult) => {
          if (finished) return;
          finished = true;
          source.onended = null;
          source.disconnect();
          if (this.active?.source === source) {
            this.active = null;
            this.pending = false;
            this.onState('ready');
          }
          resolve(result);
        };
        this.active = { source, finish };
        source.onended = () => finish(generation === this.generation ? 'ended' : 'stopped');
        try {
          source.start(context.currentTime + delay);
          this.onState('playing');
        } catch {
          source.onended = null;
          source.disconnect();
          this.active = null;
          reject(new Error('音声を再生できません。もう一度お試しください。'));
        }
      });
    } catch (error) {
      if (generation !== this.generation) return 'stopped';
      this.pending = false;
      this.onState('error');
      throw error;
    }
  }

  setVolume(volume: number): void {
    if (!Number.isFinite(volume) || volume < 0 || volume > 1) throw new Error('音量は0から1の範囲で指定してください。');
    this.volume = volume;
    if (this.gain && this.context) this.gain.gain.setValueAtTime(volume, this.context.currentTime);
  }

  stop(): void {
    this.generation++;
    this.pending = false;
    const active = this.active;
    if (active) {
      // stop()でもendedが発火するため、先に自然終了のハンドラを外す。
      active.source.onended = null;
      active.source.stop();
      active.finish('stopped');
    }
  }

  dispose(): void {
    this.stop();
    this.stopEffects();
    for (const abort of this.effectAborts) abort.abort();
    this.effectAborts.clear();
    this.effectLoads.clear();
    this.effects.clear();
    this.loadAbort?.abort();
    this.loading = null;
    this.loadAbort = null;
    this.buffer = null;
    this.gain?.disconnect();
    this.gain = null;
    const context = this.context;
    this.context = null;
    if (context) {
      context.onstatechange = null;
      if (context.state !== 'closed') void context.close().catch(() => {});
    }
    this.onState('idle');
  }
}
