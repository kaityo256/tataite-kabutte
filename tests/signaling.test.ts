import { deflate } from 'pako';
import { expect, it } from 'vitest';
import { checkSignalRole, decodeSignal, encodeSignal, validateSignal, type Signal } from '../src/network/signaling';

const signal: Signal = { version: 1, sessionId: '12345678-1234-1234-1234-123456789abc', type: 'offer',
  description: { type: 'offer', sdp: 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=candidate:1 1 UDP 1 host.local 1234 typ host\r\n' } };

it('Offer/Answerを候補を削らず往復', () => {
  expect(decodeSignal(encodeSignal(signal))).toEqual(signal);
  const answer: Signal = { ...signal, type: 'answer', description: { ...signal.description, type: 'answer' } };
  expect(decodeSignal(encodeSignal(answer))).toEqual(answer);
});
it.each(['https://example.com', 'TKJP1:', 'TKJP1:!', 'TKJP1:A', 'TKJP1:abcdefg', 'TKJP1:' + 'a'.repeat(2300)])('無効なQRを拒否', (code) => {
  expect(() => decodeSignal(code)).toThrow();
});
it('圧縮爆弾を展開サイズの上限で拒否', () => {
  const bytes = deflate(new TextEncoder().encode('x'.repeat(1_000_000)));
  const code = 'TKJP1:' + btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  expect(() => decodeSignal(code)).toThrow();
});
it('型、バージョン、SDP種別を検証', () => {
  for (const value of [null, {}, { ...signal, version: 2 }, { ...signal, sessionId: '' },
    { ...signal, description: { type: 'answer', sdp: signal.description.sdp } }])
    expect(() => validateSignal(value)).toThrow();
});
it('自己QR、Offer衝突、異なるAnswerを拒否', () => {
  expect(() => checkSignalRole(signal, null, null)).not.toThrow();
  expect(() => checkSignalRole(signal, 'host', signal.sessionId)).toThrow('自分のQR');
  expect(() => checkSignalRole({ ...signal, sessionId: 'another-session-1234' }, 'host', signal.sessionId)).toThrow('双方');
  const answer = { ...signal, type: 'answer' as const };
  expect(() => checkSignalRole(answer, 'host', signal.sessionId)).not.toThrow();
  expect(() => checkSignalRole(answer, 'guest', signal.sessionId)).toThrow();
  expect(() => checkSignalRole(answer, 'host', 'another-session-1234')).toThrow();
});
