import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioManager } from '../src/audio/audioManager';

class FakeSource {
  buffer: AudioBuffer | null = null;
  onended: (() => void) | null = null;
  connect = vi.fn();
  disconnect = vi.fn();
  start = vi.fn();
  stop = vi.fn(() => this.onended?.());
}

class FakeContext {
  static all: FakeContext[] = [];
  state = 'suspended';
  currentTime = 5;
  destination = {};
  onstatechange: (() => void) | null = null;
  sources: FakeSource[] = [];
  gain = { gain: { value: 1, setValueAtTime: vi.fn() }, connect: vi.fn(), disconnect: vi.fn() };
  constructor() { FakeContext.all.push(this); }
  createGain = () => this.gain;
  createBufferSource = () => { const source = new FakeSource(); this.sources.push(source); return source; };
  resume = vi.fn(async () => { this.state = 'running'; });
  close = vi.fn(async () => { this.state = 'closed'; });
  decodeAudioData = vi.fn(async (_bytes: ArrayBuffer) => ({ duration: 1.312 }));
}

const response = (ok = true) => ({ ok, arrayBuffer: async () => new ArrayBuffer(8) });
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
let managers: AudioManager[];
const makeManager = (onState = vi.fn(), onInterrupted = vi.fn()) => {
  const manager = new AudioManager('/tataite-kabutte/', onState, onInterrupted);
  managers.push(manager); return manager;
};
const context = () => FakeContext.all.at(-1)!;

beforeEach(() => {
  vi.useFakeTimers();
  FakeContext.all = []; managers = [];
  vi.stubGlobal('AudioContext', FakeContext);
  vi.stubGlobal('fetch', vi.fn(async () => response()));
});
afterEach(async () => {
  managers.forEach((manager) => manager.dispose()); await flush();
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});

describe('音声の準備', () => {
  it('ユーザー操作内で最初のawaitより前にresumeし、配信ベースパスから読み込む', async () => {
    const manager = makeManager();
    const preparing = manager.prepare();
    expect(context().resume).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith('/tataite-kabutte/assets/audio/voice/janken.ogg', expect.objectContaining({ signal: expect.any(AbortSignal) }));
    await preparing;
    expect(context().decodeAudioData).toHaveBeenCalledOnce();
  });
  it('準備の重複呼び出しで読み込み・デコードを共有', async () => {
    const manager = makeManager();
    await Promise.all([manager.prepare(), manager.prepare()]);
    await manager.prepare();
    expect(fetch).toHaveBeenCalledOnce();
    expect(context().decodeAudioData).toHaveBeenCalledOnce();
  });
  it.each(['http', 'decode'])('Oggの%s失敗時にWAVへ切り替え', async (failure) => {
    if (failure === 'http') vi.mocked(fetch).mockResolvedValueOnce(response(false) as Response);
    const manager = makeManager();
    const preparing = manager.prepare();
    if (failure === 'decode') context().decodeAudioData.mockRejectedValueOnce(new Error('unsupported'));
    await preparing;
    expect(fetch).toHaveBeenCalledWith('/tataite-kabutte/assets/audio/voice/janken.wav', expect.anything());
  });
  it('両形式を取得できない場合は通知し、再試行できる', async () => {
    vi.mocked(fetch).mockResolvedValue(response(false) as Response);
    const manager = makeManager();
    await expect(manager.playCue()).rejects.toThrow('掛け声を読み込めません');
    vi.mocked(fetch).mockResolvedValue(response() as Response);
    await manager.prepare();
    expect(context().decodeAudioData).toHaveBeenCalledOnce();
  });
  it('読み込み・デコードが応答しなくても期限で終了', async () => {
    vi.mocked(fetch).mockReturnValue(new Promise(() => {}));
    const manager = makeManager();
    const playing = manager.playCue();
    const rejected = expect(playing).rejects.toThrow('時間切れ');
    await vi.advanceTimersByTimeAsync(10_000); await rejected;
    expect(context().sources).toHaveLength(0);
  });
  it('resumeが応答しない場合も期限で終了', async () => {
    const manager = makeManager(); await manager.prepare();
    context().state = 'suspended'; context().resume.mockReturnValue(new Promise(() => {}));
    const rejected = expect(manager.playCue()).rejects.toThrow('有効にできません');
    await vi.advanceTimersByTimeAsync(5000); await rejected;
  });
  it('ブラウザが再開を拒否した場合は日本語で通知', async () => {
    const manager = makeManager(); await manager.prepare();
    context().state = 'suspended'; context().resume.mockRejectedValueOnce(new Error('NotAllowedError'));
    await expect(manager.playCue()).rejects.toThrow('音声を有効にできません');
  });
  it('Web Audio非対応なら説明付きで失敗する', async () => {
    vi.stubGlobal('AudioContext', undefined);
    await expect(makeManager().playCue()).rejects.toThrow('対応していません');
  });
});

describe('再生のライフサイクル', () => {
  it('ハードコードした長さやタイマーでは終了せず、endedでのみ自然終了', async () => {
    const manager = makeManager();
    const ended = vi.fn();
    const playing = manager.playCue().then(ended); await flush();
    const source = context().sources[0]!;
    expect(source.buffer).toEqual({ duration: 1.312 });
    expect(source.start).toHaveBeenCalledWith(5);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(ended).not.toHaveBeenCalled();
    source.onended?.(); await playing;
    expect(ended).toHaveBeenCalledWith('ended');
    expect(source.disconnect).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('stop由来のendedと後から届く古いイベントは自然終了にしない', async () => {
    const manager = makeManager(); const playing = manager.playCue(); await flush();
    const source = context().sources[0]!;
    const staleEnded = source.onended!;
    manager.stop(); staleEnded();
    await expect(playing).resolves.toBe('stopped');
    expect(source.stop).toHaveBeenCalledOnce();
    expect(source.disconnect).toHaveBeenCalledOnce();
  });
  it('再生中の再要求は古い再生を停止し、デコード済みバッファを再利用', async () => {
    const manager = makeManager(); const first = manager.playCue(); await flush();
    const second = manager.playCue(); await flush();
    await expect(first).resolves.toBe('stopped');
    expect(context().sources).toHaveLength(2);
    expect(fetch).toHaveBeenCalledOnce();
    context().sources[1]!.onended?.(); await expect(second).resolves.toBe('ended');
  });
  it('準備中に停止すると、デコードが遅れて完了しても再生しない', async () => {
    let complete!: (value: { duration: number }) => void;
    const manager = makeManager(); const playing = manager.playCue();
    context().decodeAudioData.mockReturnValue(new Promise((resolve) => { complete = resolve; }));
    await flush(); manager.stop(); complete({ duration: 2.5 });
    await expect(playing).resolves.toBe('stopped');
    expect(context().sources).toHaveLength(0);
  });
  it('performance.nowからAudioContextの時計へ変換して予約', async () => {
    const manager = makeManager(); await manager.prepare();
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    const playing = manager.playCue(2500); await flush();
    expect(context().sources[0]!.start).toHaveBeenCalledWith(6.5);
    manager.stop(); await playing;
  });
  it.each([-1, NaN, Infinity])('無効または過去の予約時刻%sを拒否', async (time) => {
    await expect(makeManager().playCue(time)).rejects.toThrow('予定時刻');
    expect(context().sources).toHaveLength(0);
  });
  it('OSによる音声中断は再生を停止して通知', async () => {
    const interrupted = vi.fn(); const manager = makeManager(vi.fn(), interrupted);
    const playing = manager.playCue(); await flush();
    context().state = 'interrupted'; context().onstatechange?.();
    await expect(playing).resolves.toBe('stopped'); expect(interrupted).toHaveBeenCalledOnce();
  });
  it('disposeで再生・コンテキストを終了し、再び操作すれば作り直す', async () => {
    const manager = makeManager(); const playing = manager.playCue(); await flush();
    const previous = context(); manager.dispose();
    await expect(playing).resolves.toBe('stopped');
    expect(previous.close).toHaveBeenCalledOnce(); expect(previous.gain.disconnect).toHaveBeenCalledOnce();
    await manager.prepare(); expect(context()).not.toBe(previous);
  });
  it('読み込み中のdisposeで遅い結果を破棄し、待機を中止', async () => {
    let complete!: (value: Response) => void;
    vi.mocked(fetch).mockReturnValue(new Promise((resolve) => { complete = resolve; }));
    const manager = makeManager(); const playing = manager.playCue();
    manager.dispose(); await expect(playing).resolves.toBe('stopped');
    complete(response() as Response); await flush();
    expect(context().sources).toHaveLength(0); expect(vi.getTimerCount()).toBe(0);
  });
  it('音量を保持し、無音・上限・不正値を扱う', async () => {
    const manager = makeManager(); manager.setVolume(0); await manager.prepare();
    expect(context().gain.gain.value).toBe(0);
    manager.setVolume(1); expect(context().gain.gain.setValueAtTime).toHaveBeenCalledWith(1, 5);
    for (const volume of [-1, 1.01, NaN, Infinity]) expect(() => manager.setVolume(volume)).toThrow();
  });
});

describe('効果音', () => {
  it('6種類を先読みし、選択時は再取得せず掛け声と同じ音量につなぐ', async () => {
    const manager = makeManager(); manager.setVolume(0.3);
    const preparing = manager.prepareEffects();
    expect(context().resume).toHaveBeenCalledOnce();
    await preparing;
    expect(fetch).toHaveBeenCalledTimes(6);
    expect(context().gain.gain.value).toBe(0.3);
    await expect(manager.playEffect('select')).resolves.toBe(true);
    expect(fetch).toHaveBeenCalledTimes(6);
    expect(context().sources[0]!.connect).toHaveBeenCalledWith(context().gain);
    context().sources[0]!.onended?.();
    expect(context().sources[0]!.disconnect).toHaveBeenCalledOnce();
  });
  it.each(['http', 'decode'])('効果音Oggの%s失敗でWAVを再生する', async (failure) => {
    const manager = makeManager();
    if (failure === 'http') vi.mocked(fetch).mockResolvedValueOnce(response(false) as Response);
    const playing = manager.playEffect('hammer');
    if (failure === 'decode') context().decodeAudioData.mockRejectedValueOnce(new Error('unsupported'));
    await expect(playing).resolves.toBe(true);
    expect(fetch).toHaveBeenCalledWith('/tataite-kabutte/assets/audio/se/hammer.wav', expect.anything());
  });
  it('効果音欠落でも掛け声が再生でき、効果音は再試行できる', async () => {
    const manager = makeManager();
    vi.mocked(fetch).mockResolvedValue(response(false) as Response);
    await expect(manager.playEffect('guard')).resolves.toBe(false);
    vi.mocked(fetch).mockResolvedValue(response() as Response);
    const cue = manager.playCue(); await flush();
    await expect(manager.playEffect('guard')).resolves.toBe(true);
    expect(context().sources[0]!.stop).not.toHaveBeenCalled();
    context().sources[0]!.onended?.(); await expect(cue).resolves.toBe('ended');
  });
  it('掛け声のstopと効果音の停止を独立させ、中断時は予約した得点音も止める', async () => {
    const manager = makeManager();
    await manager.playEffect('point', 180);
    const point = context().sources[0]!;
    expect(point.start).toHaveBeenCalledWith(5.18);
    manager.stop(); expect(point.stop).not.toHaveBeenCalled();
    manager.stopEffects(); expect(point.stop).toHaveBeenCalledOnce();
    expect(point.disconnect).toHaveBeenCalledOnce();
  });
  it('効果音の準備中に画面を閉じた場合は遅れて再生しない', async () => {
    let complete!: (value: Response) => void;
    vi.mocked(fetch).mockReturnValue(new Promise((resolve) => { complete = resolve; }));
    const manager = makeManager(); const playing = manager.playEffect('select');
    manager.stopEffects(); complete(response() as Response);
    await expect(playing).resolves.toBe(false);
    expect(context().sources).toHaveLength(0);
  });
  it('応答しない読み込みをdisposeで終了し、タイマーを残さない', async () => {
    vi.mocked(fetch).mockReturnValue(new Promise(() => {}));
    const manager = makeManager(); const playing = manager.playEffect('select');
    manager.dispose(); await expect(playing).resolves.toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('効果音読み込みの時間切れでも無音で継続', async () => {
    vi.mocked(fetch).mockReturnValue(new Promise(() => {}));
    const playing = makeManager().playEffect('select');
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(playing).resolves.toBe(false);
  });
  it('同時再生は4音までで、OS中断時に全て停止', async () => {
    const manager = makeManager();
    for (let i = 0; i < 5; i++) await manager.playEffect('select');
    expect(context().sources[0]!.stop).toHaveBeenCalledOnce();
    context().state = 'interrupted'; context().onstatechange?.();
    for (const source of context().sources) expect(source.stop).toHaveBeenCalledOnce();
  });
});
