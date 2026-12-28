import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// QRコーデックを分離し、実際のPeerクラスをインメモリのWebRTC代替で接続する。
// 本物の圧縮・型検証はsignaling.test.tsで独立して検証する。
vi.mock('../src/network/signaling', () => ({
  encodeSignal: JSON.stringify,
  decodeSignal: JSON.parse,
  checkSignalRole: (signal: { type: string; sessionId: string }, role: string | null, sessionId: string | null) => {
    if (signal.type === 'offer' && role) throw new Error('Offer衝突');
    if (signal.type === 'answer' && (role !== 'host' || sessionId !== signal.sessionId)) throw new Error('別セッション');
  },
}));

import { Peer, waitForIce } from '../src/network/peer';
import { MultiplayerGame } from '../src/game/multiplayer';
import type { GameTransport } from '../src/network/gameProtocol';

class FakeChannel {
  label = 'tkjp-v1';
  readyState = 'connecting';
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  remote: FakeChannel | null = null;
  drop = false;
  open(): void { this.readyState = 'open'; this.onopen?.(); }
  send(data: string): void {
    if (this.readyState !== 'open') throw new Error('closed');
    if (!this.drop) queueMicrotask(() => { this.remote?.onmessage?.({ data }); });
  }
  close(): void { this.readyState = 'closed'; }
}

class FakePC extends EventTarget {
  static all: FakePC[] = [];
  static instances = new Map<string, FakePC>();
  id = crypto.randomUUID();
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  iceGatheringState = 'complete';
  signalingState = 'stable';
  connectionState = 'new';
  ondatachannel: ((event: { channel: FakeChannel }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  channel: FakeChannel | null = null;
  constructor(readonly configuration: RTCConfiguration) {
    super(); FakePC.all.push(this); FakePC.instances.set(this.id, this);
  }
  createDataChannel(): FakeChannel { return this.channel = new FakeChannel(); }
  async createOffer(): Promise<RTCSessionDescriptionInit> { return { type: 'offer', sdp: this.id }; }
  async createAnswer(): Promise<RTCSessionDescriptionInit> { return { type: 'answer', sdp: this.id }; }
  async setLocalDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.localDescription = description;
    this.signalingState = description.type === 'offer' ? 'have-local-offer' : 'stable';
  }
  async setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.remoteDescription = description;
    if (description.type === 'answer') {
      const guest = FakePC.instances.get(description.sdp!)!;
      const hostChannel = this.channel!;
      const guestChannel = guest.channel = new FakeChannel();
      hostChannel.remote = guestChannel; guestChannel.remote = hostChannel;
      guest.ondatachannel?.({ channel: guestChannel });
      this.connectionState = guest.connectionState = 'connected';
      hostChannel.open(); guestChannel.open();
    }
  }
  close(): void { this.connectionState = 'closed'; }
}

const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
let peers: Peer[];
const makePeer = () => { const peer = new Peer(() => {}); peers.push(peer); return peer; };
const paired = async (): Promise<[Peer, Peer]> => {
  const host = makePeer(), guest = makePeer();
  await host.prepareQr();
  await guest.acceptQr(host.state.qr!);
  await host.acceptQr(guest.state.qr!);
  await flush();
  return [host, guest];
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('RTCPeerConnection', FakePC);
  FakePC.all = []; FakePC.instances.clear(); peers = [];
});
afterEach(() => { peers.forEach((peer) => peer.reset()); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('ペアリングとDataChannel', () => {
  it('QR表示だけでチェックを付けず、相互確認後に双方完了', async () => {
    const host = makePeer(), guest = makePeer();
    await host.prepareQr();
    expect(host.state).toMatchObject({ phase: 'pairing', scanned: false, selfRead: false });
    expect(FakePC.all[0]!.configuration).toEqual({ iceServers: [] });
    await guest.acceptQr(host.state.qr!);
    expect(guest.state).toMatchObject({ phase: 'pairing', scanned: true, selfRead: false });
    await host.acceptQr(guest.state.qr!);
    await flush();
    for (const peer of [host, guest]) expect(peer.state).toMatchObject({ phase: 'connected', scanned: true, selfRead: true, qr: null });
  });
  it('双方向のTEST/ACKを確認し、二重送信しない', async () => {
    const [host, guest] = await paired();
    host.sendTest(); host.sendTest(); guest.sendTest();
    await flush();
    for (const peer of [host, guest]) expect(peer.state).toMatchObject({ testSent: true, testReceived: true, testConfirmed: true });
    await vi.advanceTimersByTimeAsync(35_000);
    expect(host.state.phase).toBe('connected');
    expect(guest.state.phase).toBe('connected');
  });
  it('終了を通知・応答して両側の状態をクリア', async () => {
    const [host, guest] = await paired();
    host.end(); await flush();
    await vi.advanceTimersByTimeAsync(1000);
    for (const peer of [host, guest]) expect(peer.state).toMatchObject({ phase: 'idle', scanned: false, selfRead: false, qr: null, testSent: false });
    expect(FakePC.all.every((pc) => pc.connectionState === 'closed')).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('終了が競合しても接続を閉じる', async () => {
    const [host, guest] = await paired();
    host.end(); guest.end(); await flush();
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.state.phase).toBe('idle'); expect(guest.state.phase).toBe('idle');
  });
  it('通信確認の無応答をnoneなどと解釈せずエラーで終了', async () => {
    const [host] = await paired();
    FakePC.all[0]!.channel!.drop = true;
    host.sendTest();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(host.state.phase).toBe('error'); expect(host.state.scanned).toBe(false);
  });
  it('disconnectedの猶予中に復帰すれば継続', async () => {
    const [host] = await paired();
    const pc = FakePC.all[0]!;
    pc.connectionState = 'disconnected'; pc.onconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(4000);
    pc.connectionState = 'connected'; pc.onconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(2000);
    expect(host.state.phase).toBe('connected');
    pc.connectionState = 'disconnected'; pc.onconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(5000);
    expect(host.state.phase).toBe('error');
  });
  it('古いチャンネルからのメッセージ・重複を無視', async () => {
    const [host, guest] = await paired();
    const channel = FakePC.all[0]!.channel!;
    const receive = channel.onmessage!;
    const guestPc = FakePC.all[1]!;
    const sent: string[] = [];
    const send = guestPc.channel!.send.bind(guestPc.channel);
    guestPc.channel!.send = (data) => { sent.push(data); send(data); };
    guest.sendTest(); await flush();
    const test = sent.find((data) => JSON.parse(data).type === 'TEST')!;
    receive({ data: test }); await flush();
    expect(host.state.phase).toBe('connected');
    host.reset();
    receive({ data: test });
    expect(host.state.phase).toBe('idle');
  });
  it('準備の途中でリセットした場合、後からQRを公開しない', async () => {
    const peer = makePeer();
    const preparing = peer.prepareQr(); peer.reset(); await preparing;
    expect(peer.state.phase).toBe('idle'); expect(peer.state.qr).toBeNull();
    expect(FakePC.all[0]!.connectionState).toBe('closed');
  });
  it('Answer交換後の接続タイムアウトで破棄', async () => {
    const host = makePeer();
    await host.prepareQr();
    const signal = JSON.parse(host.state.qr!);
    const pc = FakePC.all[0]!;
    pc.setRemoteDescription = async () => {};
    await host.acceptQr(JSON.stringify({ ...signal, type: 'answer' }));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(host.state.phase).toBe('error'); expect(pc.connectionState).toBe('closed');
  });
  it('実際のPeerプロトコルを通して二人対戦の選択まで自動進行', async () => {
    const [host, guest] = await paired();
    const transport = (peer: Peer): GameTransport => ({ role: peer.playerId!, send: (body) => peer.sendGame(body),
      subscribe: (listener) => peer.subscribeGame(listener), disconnect: (message) => peer.disconnect(message) });
    const audio = { prepare: async () => {}, playCue: async () => 'ended' as const, stop: () => {}, cueDurationMs: 1000 };
    const a = new MultiplayerGame(transport(host), audio, () => {});
    const b = new MultiplayerGame(transport(guest), audio, () => {});
    a.start(); b.start(); await vi.advanceTimersByTimeAsync(500);
    expect(a.snapshot.phase).toBe('choice'); expect(b.snapshot.phase).toBe('choice');
    a.chooseTarget(5); b.chooseTarget(3); await vi.advanceTimersByTimeAsync(1100);
    expect(a.snapshot.phase).toBe('hand'); expect(b.snapshot.phase).toBe('hand');
    expect(a.snapshot.score?.target).toBe(3); expect(b.snapshot.score?.target).toBe(3);
    expect(host.state.phase).toBe('connected'); expect(guest.state.phase).toBe('connected');
    a.end(); b.end();
  });
});

describe('ICE収集', () => {
  it('完了イベントを待ち、完了後はタイマーを残さない', async () => {
    const pc = new FakePC({ iceServers: [] }); pc.iceGatheringState = 'gathering';
    const promise = waitForIce(pc as unknown as RTCPeerConnection, new AbortController().signal);
    pc.iceGatheringState = 'complete'; pc.dispatchEvent(new Event('icegatheringstatechange'));
    await promise; expect(vi.getTimerCount()).toBe(0);
  });
  it('キャンセルと時間切れで待機を終了', async () => {
    const pc = new FakePC({ iceServers: [] }); pc.iceGatheringState = 'gathering';
    const abort = new AbortController();
    const promise = waitForIce(pc as unknown as RTCPeerConnection, abort.signal);
    const rejected = expect(promise).rejects.toThrow('中止'); abort.abort(); await rejected;
    const timeout = waitForIce(pc as unknown as RTCPeerConnection, new AbortController().signal);
    const timedOut = expect(timeout).rejects.toThrow('時間切れ');
    await vi.advanceTimersByTimeAsync(15_000); await timedOut;
    expect(vi.getTimerCount()).toBe(0);
  });
});
