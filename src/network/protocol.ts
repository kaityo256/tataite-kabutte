import { PROTOCOL_VERSION } from '../config';
import type { PlayerId } from '../types';
import { isSessionId } from './ids';
import { validateGameBody, type GameBody } from './gameProtocol';

export type Body =
  | GameBody
  | { type: 'HELLO'; role: PlayerId }
  | { type: 'READY' }
  | { type: 'TEST'; nonce: string }
  | { type: 'TEST_ACK'; nonce: string }
  | { type: 'PING'; nonce: string }
  | { type: 'PONG'; nonce: string }
  | { type: 'END_SESSION' }
  | { type: 'END_ACK' };

export type Message = Body & { protocolVersion: typeof PROTOCOL_VERSION; sessionId: string; messageId: string };

export function parseMessage(raw: unknown, sessionId: string, remoteRole: PlayerId): Message {
  if (typeof raw !== 'string' || raw.length > 4096) throw new Error('通信データのサイズまたは形式が不正です。');
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error('通信データが壊れています。'); }
  if (!parsed || typeof parsed !== 'object') throw new Error('通信データが不正です。');
  const m = parsed as Record<string, unknown>;
  if (m.protocolVersion !== PROTOCOL_VERSION || !isSessionId(m.sessionId) || m.sessionId !== sessionId ||
      typeof m.messageId !== 'string' || !/^[1-9][0-9]{0,8}$/.test(m.messageId)) throw new Error('通信のバージョンまたは接続IDが一致しません。');
  switch (m.type) {
    case 'HELLO':
      if (m.role !== remoteRole) throw new Error('相手の接続役割が一致しません。');
      break;
    case 'READY': case 'END_SESSION': case 'END_ACK': break;
    case 'TEST': case 'TEST_ACK': case 'PING': case 'PONG':
      if (!isSessionId(m.nonce)) throw new Error('確認メッセージが不正です。');
      break;
    default: validateGameBody(m, remoteRole);
  }
  return m as Message;
}
