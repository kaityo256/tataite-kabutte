import { CONNECT_TIMEOUT_MS, DISCONNECT_GRACE_MS, ICE_GATHER_TIMEOUT_MS, MESSAGE_TIMEOUT_MS, PROTOCOL_VERSION } from '../config';
import { otherPlayer, type PlayerId } from '../types';
import { parseMessage, type Body } from './protocol';
import { checkSignalRole, decodeSignal, encodeSignal, type Signal } from './signaling';
import { isGameBody, type GameBody } from './gameProtocol';

export interface PairingState {
  phase: 'idle' | 'preparing' | 'pairing' | 'connecting' | 'connected' | 'ending' | 'error';
  scanned: boolean;
  selfRead: boolean;
  qr: string | null;
  message: string;
  testSent: boolean;
  testReceived: boolean;
  testConfirmed: boolean;
  unstable: boolean;
}

const initial = (): PairingState => ({ phase: 'idle', scanned: false, selfRead: false, qr: null,
  message: '2台を同じWi-Fiにつないで、QRを交換しましょう。', testSent: false, testReceived: false, testConfirmed: false, unstable: false });

export function waitForIce(pc: RTCPeerConnection, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', changed);
      signal.removeEventListener('abort', aborted);
      if (error) reject(error); else resolve();
    };
    const changed = () => { if (pc.iceGatheringState === 'complete') finish(); };
    const aborted = () => finish(new Error('接続の準備を中止しました。'));
    const timer = setTimeout(() => finish(new Error('接続情報の収集が時間切れになりました。Wi-Fiを確認してやり直してください。')), ICE_GATHER_TIMEOUT_MS);
    pc.addEventListener('icegatheringstatechange', changed);
    signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted) aborted(); else changed();
  });
}

export class Peer {
  state = initial();
  private pc: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private role: PlayerId | null = null;
  private sessionId: string | null = null;
  private abort = new AbortController();
  private sequence = 0;
  private receivedSequence = 0;
  private hello = false;
  private ready = false;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private connectTimer?: ReturnType<typeof setTimeout>;
  private disconnectTimer?: ReturnType<typeof setTimeout>;
  private heartbeatTimer?: ReturnType<typeof setTimeout>;
  private heartbeat: string | null = null;
  private testNonce: string | null = null;
  private gameListeners = new Set<(message: GameBody) => void>();

  get playerId(): PlayerId | null { return this.role; }
  subscribeGame(listener: (message: GameBody) => void): () => void {
    this.gameListeners.add(listener);
    return () => this.gameListeners.delete(listener);
  }
  sendGame(body: GameBody): boolean { return this.state.phase === 'connected' && this.send(body); }
  disconnect(message: string): void { this.fail(message); }

  constructor(private readonly onChange: (state: PairingState) => void) {}

  private update(patch: Partial<PairingState>): void {
    this.state = { ...this.state, ...patch };
    this.onChange(this.state);
  }

  private later(callback: () => void, delay: number): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => { this.timers.delete(timer); callback(); }, delay);
    this.timers.add(timer);
    return timer;
  }

  private clear(timer?: ReturnType<typeof setTimeout>): void {
    clearTimeout(timer);
    if (timer !== undefined) this.timers.delete(timer);
  }

  reset(): void { this.dispose(); this.update(initial()); }

  private dispose(): void {
    this.abort.abort();
    this.abort = new AbortController();
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    const pc = this.pc;
    const channel = this.channel;
    this.pc = null;
    this.channel = null;
    if (channel) { channel.onopen = channel.onmessage = channel.onclose = channel.onerror = null; channel.close(); }
    if (pc) { pc.ondatachannel = pc.onconnectionstatechange = null; pc.close(); }
    this.role = this.sessionId = null;
    this.sequence = this.receivedSequence = 0;
    this.hello = this.ready = false;
    this.heartbeat = this.testNonce = null;
    this.gameListeners.clear();
  }

  private fail(message: string): void {
    this.dispose();
    this.update({ ...initial(), phase: 'error', message });
  }

  private create(role: PlayerId, sessionId: string): RTCPeerConnection {
    if (typeof RTCPeerConnection === 'undefined') throw new Error('このブラウザはWebRTCに対応していません。');
    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;
    this.role = role;
    this.sessionId = sessionId;
    pc.ondatachannel = (event) => {
      if (this.pc !== pc) { event.channel.close(); return; }
      if (role !== 'guest' || this.channel || event.channel.label !== 'tkjp-v1') {
        event.channel.close(); this.fail('予期しない通信チャンネルです。'); return;
      }
      this.attach(event.channel);
    };
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc || this.state.phase === 'ending') return;
      switch (pc.connectionState) {
        case 'failed': case 'closed':
          this.fail('対戦相手との接続が切れました。同じWi-Fiと端末間通信の設定を確認してください。'); break;
        case 'disconnected':
          if (this.state.phase === 'connected') this.update({ unstable: true, message: '接続が不安定です。復帰を待っています…' });
          if (!this.disconnectTimer || !this.timers.has(this.disconnectTimer))
            this.disconnectTimer = this.later(() => this.fail('対戦相手との接続が切れました。'), DISCONNECT_GRACE_MS);
          break;
        case 'connected':
          this.clear(this.disconnectTimer);
          if (this.state.unstable) this.update({ unstable: false, message: '接続が復帰しました。' });
          break;
      }
    };
    return pc;
  }

  async prepareQr(): Promise<void> {
    if (this.state.qr || this.state.phase === 'preparing' || this.state.phase === 'connected' || this.state.phase === 'ending') return;
    if (this.role) return;
    if (this.state.phase === 'error') this.reset();
    const token = this.abort.signal;
    try {
      this.update({ phase: 'preparing', message: '接続情報を準備しています…' });
      const pc = this.create('host', crypto.randomUUID());
      this.attach(pc.createDataChannel('tkjp-v1', { ordered: true }));
      const offer = await pc.createOffer();
      if (token.aborted) return;
      await pc.setLocalDescription(offer);
      await waitForIce(pc, token);
      if (token.aborted) return;
      this.publishQr(pc, 'offer');
    } catch (error) { if (!token.aborted) this.fail(errorText(error)); }
  }

  async acceptQr(code: string): Promise<void> {
    if (['preparing', 'connecting', 'connected', 'ending'].includes(this.state.phase)) throw new Error('現在の接続処理が完了するまでお待ちください。');
    const signal = decodeSignal(code);
    try { checkSignalRole(signal, this.role, this.sessionId); }
    catch (error) {
      if (signal.type === 'offer' && this.role && signal.sessionId !== this.sessionId) this.fail(errorText(error));
      throw error;
    }
    if (this.state.phase === 'error') this.reset();
    const token = this.abort.signal;
    try {
      this.update({ phase: 'preparing', message: '相手の接続情報を受け入れています…' });
      if (signal.type === 'offer') {
        const pc = this.create('guest', signal.sessionId);
        await pc.setRemoteDescription(signal.description);
        if (token.aborted) return;
        const answer = await pc.createAnswer();
        if (token.aborted) return;
        await pc.setLocalDescription(answer);
        await waitForIce(pc, token);
        if (token.aborted) return;
        this.update({ scanned: true });
        this.publishQr(pc, 'answer');
      } else {
        const pc = this.pc;
        if (!pc || pc.signalingState !== 'have-local-offer') throw new Error('回答を受け取れる状態ではありません。接続をやり直してください。');
        // setRemoteDescription中にopenが発火しても状態を巻き戻さない。
        this.update({ scanned: true, selfRead: true, phase: 'connecting', message: 'QR交換完了。直接接続を確認しています…' });
        this.connectTimer = this.later(() => this.fail('直接接続が時間切れになりました。同じWi-Fiでも端末間通信が禁止されていると接続できません。'), CONNECT_TIMEOUT_MS);
        await pc.setRemoteDescription(signal.description);
      }
    } catch (error) { if (!token.aborted) { this.fail(errorText(error)); throw error; } }
  }

  private publishQr(pc: RTCPeerConnection, type: Signal['type']): void {
    const description = pc.localDescription;
    if (!description || !this.sessionId) throw new Error('接続情報を作成できませんでした。');
    const qr = encodeSignal({ version: 1, sessionId: this.sessionId, type, description: { type, sdp: description.sdp } });
    this.update({ qr, phase: 'pairing', message: type === 'offer'
      ? '相手にこのQRをスキャンしてもらい、次に相手のQRをスキャンしてください。'
      : '相手のQRを読み取りました。「自分をスキャンしてもらう」で回答QRを見せてください。' });
  }

  private attach(channel: RTCDataChannel): void {
    this.channel = channel;
    channel.onopen = () => {
      if (this.channel !== channel || !this.role) return;
      this.clear(this.connectTimer);
      this.connectTimer = this.later(() => this.fail('相手との初期確認が時間切れになりました。'), MESSAGE_TIMEOUT_MS);
      this.send({ type: 'HELLO', role: this.role });
    };
    channel.onmessage = (event: MessageEvent<unknown>) => {
      if (this.channel !== channel || !this.sessionId || !this.role) return;
      try {
        const message = parseMessage(event.data, this.sessionId, otherPlayer(this.role));
        const sequence = Number(message.messageId);
        if (sequence <= this.receivedSequence) return;
        this.receivedSequence = sequence;
        if (message.type === 'END_SESSION') {
          this.cancelTimers();
          this.send({ type: 'END_ACK' });
          this.update({ phase: 'ending', message: '相手が接続を終了しました。' });
          this.later(() => this.reset(), 200);
          return;
        }
        if (message.type === 'END_ACK') { if (this.state.phase === 'ending') this.reset(); return; }
        if (this.state.phase === 'ending') return;
        if (message.type === 'HELLO') {
          if (this.hello) return;
          this.hello = true;
          this.update({ selfRead: true });
          this.send({ type: 'READY' });
        } else if (message.type === 'READY') {
          if (!this.hello) throw new Error('相互確認の順序が不正です。');
          this.ready = true;
        } else {
          if (this.state.phase !== 'connected') throw new Error('接続確認前の通信です。');
          switch (message.type) {
            case 'TEST': this.update({ testReceived: true }); this.send({ type: 'TEST_ACK', nonce: message.nonce }); break;
            case 'TEST_ACK':
              if (message.nonce === this.testNonce) { this.clear(this.testTimer); this.update({ testConfirmed: true, message: '自分のテスト送信が相手に届きました。' }); }
              break;
            case 'PING': this.send({ type: 'PONG', nonce: message.nonce }); break;
            case 'PONG': if (message.nonce === this.heartbeat) { this.heartbeat = null; this.clear(this.heartbeatTimer); } break;
            default:
              if (isGameBody(message)) for (const listener of this.gameListeners) listener(message);
          }
        }
        if (this.hello && this.ready && this.state.phase !== 'connected') {
          this.clear(this.connectTimer);
          this.update({ phase: 'connected', scanned: true, selfRead: true, qr: null, message: '接続できました！ 対戦を準備しています…' });
          this.scheduleHeartbeat();
        }
      } catch (error) { this.fail(errorText(error)); }
    };
    channel.onclose = () => {
      if (this.channel === channel) {
        if (this.state.phase === 'ending') this.reset();
        else this.fail('対戦相手との接続が切れました。');
      }
    };
    channel.onerror = () => { if (this.channel === channel) this.fail('通信エラーが発生しました。接続をやり直してください。'); };
  }

  private send(body: Body): boolean {
    if (this.channel?.readyState !== 'open' || !this.sessionId) return false;
    try {
      this.channel.send(JSON.stringify({ ...body, protocolVersion: PROTOCOL_VERSION, sessionId: this.sessionId, messageId: String(++this.sequence) }));
      return true;
    } catch { this.fail('相手に送信できませんでした。'); return false; }
  }

  private scheduleHeartbeat(): void {
    this.later(() => {
      if (this.state.phase !== 'connected') return;
      this.heartbeat = crypto.randomUUID();
      if (this.send({ type: 'PING', nonce: this.heartbeat })) {
        this.heartbeatTimer = this.later(() => this.fail('対戦相手から応答がありません。接続をやり直してください。'), MESSAGE_TIMEOUT_MS);
        this.scheduleHeartbeat();
      }
    }, MESSAGE_TIMEOUT_MS + 1000);
  }

  private testTimer?: ReturnType<typeof setTimeout>;
  sendTest(): void {
    if (this.state.phase !== 'connected' || this.state.testSent) return;
    this.testNonce = crypto.randomUUID();
    if (this.send({ type: 'TEST', nonce: this.testNonce })) {
      this.update({ testSent: true, message: '確認メッセージを送信しました。相手の応答を待っています…' });
      this.testTimer = this.later(() => this.fail('テスト送信への応答がありません。'), MESSAGE_TIMEOUT_MS);
    }
  }

  end(): void {
    if (this.state.phase === 'ending') return;
    if (this.channel?.readyState === 'open') {
      this.cancelTimers();
      this.update({ phase: 'ending', message: '接続を終了しています…' });
      if (this.send({ type: 'END_SESSION' })) this.later(() => this.reset(), 700);
    } else this.reset();
  }

  private cancelTimers(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '処理に失敗しました。もう一度お試しください。';
}
