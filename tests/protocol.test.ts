import { expect, it } from 'vitest';
import { parseMessage } from '../src/network/protocol';
import { PROTOCOL_VERSION } from '../src/config';

const sessionId = '12345678-1234-1234-1234-123456789abc';
const message = { protocolVersion: PROTOCOL_VERSION, sessionId, type: 'HELLO', role: 'guest', messageId: '1' };
const parse = (value: unknown) => parseMessage(JSON.stringify(value), sessionId, 'guest');

it('セッション・バージョン・接続上の役割を確認', () => expect(parse(message)).toEqual(message));
it.each([
  { ...message, protocolVersion: 1 }, { ...message, sessionId: 'other-session-id-1234' },
  { ...message, role: 'host' }, { ...message, messageId: '0' }, { ...message, messageId: '1.5' },
  { ...message, messageId: 1 }, { ...message, type: 'ROUND_RESULT' }, null, [],
])('不正なメッセージを拒否', (input) => expect(() => parse(input)).toThrow());
it.each(['TEST', 'TEST_ACK', 'PING', 'PONG'])('%s のnonceを確認', (type) => {
  expect(parse({ ...message, type, nonce: sessionId }).type).toBe(type);
  expect(() => parse({ ...message, type, nonce: '<script>' })).toThrow();
});
it('JSON不正・バイナリ・過大なデータを拒否', () => {
  for (const raw of ['{', ' '.repeat(4097), new ArrayBuffer(5)])
    expect(() => parseMessage(raw, sessionId, 'guest')).toThrow();
});

const scope = { matchId: 1, roundId: 2 };
const parseHost = (body: object) => parseMessage(JSON.stringify({ ...message, ...body }), sessionId, 'host');
const parseGuest = (body: object) => parseMessage(JSON.stringify({ ...message, ...body }), sessionId, 'guest');
it('対戦のホスト限定メッセージの権限を確認', () => {
  const start = { type: 'MATCH_START', matchId: 1, target: 3, wins: { host: 0, guest: 0 } };
  expect(parseHost(start).type).toBe('MATCH_START'); expect(() => parseGuest(start)).toThrow();
  expect(() => parseGuest({ type: 'ROUND_BEGIN', ...scope })).toThrow();
  expect(() => parseGuest({ type: 'CUE_START', ...scope, cueId: 1 })).toThrow();
});
it.each([
  { type: 'MATCH_CHOICE', matchId: 0, target: 3 }, { type: 'MATCH_CHOICE', matchId: 1, target: 4 },
  { type: 'HAND_COMMIT', ...scope, hand: 'lizard' }, { type: 'HAND_COMMIT', matchId: 1, roundId: 0, hand: 'rock' },
  { type: 'ACTION', ...scope, record: { action: 'attack', reactionMs: 2000 } },
  { type: 'ACTION', ...scope, record: { action: 'none', reactionMs: 0 } },
  { type: 'AUDIO_READY', ...scope, durationMs: -1 }, { type: 'AUDIO_READY', ...scope, durationMs: 30_001 },
  { type: 'SYNC_PING', pingId: 1, t0: Infinity }, { type: 'CUE_SCHEDULE', ...scope, cueId: 0, startAt: 1 },
  { type: 'CUE_ACK', ...scope, cueId: 1, accepted: 'true' },
  { type: 'RESUME_READY', matchId: 1, pauseId: -1 },
])('不正な対戦メッセージを拒否', (body) => {
  expect(() => parseHost(body)).toThrow(); expect(() => parseGuest(body)).toThrow();
});
it('ラウンド結果の手・行動・得点・通算を検証', () => {
  const result = { type: 'ROUND_RESULT', ...scope, hands: { host: 'rock', guest: 'scissors' },
    actions: { host: { action: 'attack', reactionMs: 0 }, guest: { action: 'none', reactionMs: null } },
    result: { outcome: 'hit', awardedTo: 'host', points: 1 }, points: { host: 1, guest: 0 }, wins: { host: 0, guest: 0 } };
  expect(parseHost(result).type).toBe('ROUND_RESULT'); expect(() => parseGuest(result)).toThrow();
  for (const malformed of [{ ...result, points: { host: 6, guest: 0 } }, { ...result, wins: { host: -1, guest: 0 } },
    { ...result, result: { outcome: 'guard', points: 1, awardedTo: 'host' } }, { ...result, actions: null }])
    expect(() => parseHost(malformed)).toThrow();
});

it.each([1000, 1500, 1999])('延長された受付内の%s msを両者の通信で受理', (reactionMs) => {
  const body = { type: 'ACTION', ...scope, record: { action: 'attack', reactionMs } };
  expect(parseHost(body).type).toBe('ACTION'); expect(parseGuest(body).type).toBe('ACTION');
});
