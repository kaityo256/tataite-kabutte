import { expect, it } from 'vitest';
import { parseMessage } from '../src/network/protocol';

const sessionId = '12345678-1234-1234-1234-123456789abc';
const message = { protocolVersion: 1, sessionId, type: 'HELLO', role: 'guest', messageId: '1' };
const parse = (value: unknown) => parseMessage(JSON.stringify(value), sessionId, 'guest');

it('セッション・バージョン・接続上の役割を確認', () => expect(parse(message)).toEqual(message));
it.each([
  { ...message, protocolVersion: 2 }, { ...message, sessionId: 'other-session-id-1234' },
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
