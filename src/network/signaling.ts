import { deflate, Inflate } from 'pako';
import { isSessionId } from './ids';

export const SIGNAL_PREFIX = 'TKJP1:';
export const MAX_QR_LENGTH = 2300;
const MAX_DESCRIPTION_BYTES = 65_536;

export interface Signal {
  version: 1;
  sessionId: string;
  type: 'offer' | 'answer';
  description: RTCSessionDescriptionInit;
}

export function validateSignal(value: unknown): Signal {
  if (!value || typeof value !== 'object') throw new Error('接続情報の形式が違います。');
  const s = value as Record<string, unknown>;
  const d = s.description as Record<string, unknown> | null;
  if (s.version !== 1 || !isSessionId(s.sessionId) || (s.type !== 'offer' && s.type !== 'answer') ||
      !d || typeof d !== 'object' || d.type !== s.type || typeof d.sdp !== 'string' ||
      !d.sdp.startsWith('v=0') || d.sdp.length > MAX_DESCRIPTION_BYTES || !d.sdp.includes('m=application'))
    throw new Error('対応するバージョンの接続用QRではありません。');
  return { version: 1, sessionId: s.sessionId, type: s.type, description: { type: s.type, sdp: d.sdp } };
}

export function encodeSignal(signal: Signal): string {
  const json = new TextEncoder().encode(JSON.stringify(validateSignal(signal)));
  if (json.length > MAX_DESCRIPTION_BYTES) throw new Error('接続情報が大きすぎます。');
  const compressed = deflate(json);
  let binary = '';
  for (const byte of compressed) binary += String.fromCharCode(byte);
  const encoded = SIGNAL_PREFIX + btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  if (encoded.length > MAX_QR_LENGTH) throw new Error('接続情報が単一QRに収まりません。接続をやり直してください。');
  return encoded;
}

export function decodeSignal(code: string): Signal {
  if (code.length > MAX_QR_LENGTH || !code.startsWith(SIGNAL_PREFIX))
    throw new Error('このゲームの接続用QRを読み取ってください。');
  const payload = code.slice(SIGNAL_PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(payload) || payload.length % 4 === 1) throw new Error('QRのデータが壊れています。');
  try {
    const binary = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    const inflater = new Inflate({ chunkSize: 4096 });
    const chunks: Uint8Array[] = [];
    let size = 0;
    let completed = false;
    inflater.onEnd = (status: number) => { completed = status === 0; };
    inflater.onData = (chunk: unknown) => {
      if (!(chunk instanceof Uint8Array)) throw new Error('圧縮データの形式が違います。');
      size += chunk.length;
      if (size > MAX_DESCRIPTION_BYTES) throw new Error('展開後のデータが大きすぎます。');
      chunks.push(chunk);
    };
    inflater.push(Uint8Array.from(binary, (char) => char.charCodeAt(0)), true);
    if (!completed) throw new Error('圧縮データが壊れています。');
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return validateSignal(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  } catch {
    throw new Error('QRの接続情報を読み取れません。正しいQRを表示し直してください。');
  }
}

export function checkSignalRole(signal: Signal, role: 'host' | 'guest' | null, sessionId: string | null): void {
  if (signal.type === 'offer' && signal.sessionId === sessionId) throw new Error('自分のQRです。相手のQRを読み取ってください。');
  if (signal.type === 'offer' && role !== null)
    throw new Error('双方がQRを作成しています。「接続をやり直す」を押し、片方が「相手をスキャンする」を選んでください。');
  if (signal.type === 'answer' && (role !== 'host' || signal.sessionId !== sessionId))
    throw new Error('この接続に対する回答ではありません。ペアの相手のQRを読み取ってください。');
}
