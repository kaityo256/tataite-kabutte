import type { ActionRecord, Hand, PlayerId, RoundResult, Target } from '../types';
import { isActionRecord, isHand } from '../game/rules';

export type Pair<T> = Record<PlayerId, T>;
type MatchScope = { matchId: number };
type RoundScope = MatchScope & { roundId: number };
export type RoundReport = RoundScope & { type: 'ROUND_RESULT'; hands: Pair<Hand>;
  actions: Pair<ActionRecord> | null; result: RoundResult | null; points: Pair<number>; wins: Pair<number> };
export type GameBody =
  | { type: 'GAME_READY' }
  | { type: 'SYNC_PING'; pingId: number; t0: number }
  | { type: 'SYNC_PONG'; pingId: number; t0: number; t1: number; t2: number }
  | { type: 'CLOCK_SYNC'; offsetMs: number; rttMs: number }
  | (MatchScope & { type: 'CHOICE_BEGIN' })
  | (MatchScope & { type: 'MATCH_CHOICE'; target: Target })
  | (MatchScope & { type: 'MATCH_START'; target: Target; wins: Pair<number> })
  | (RoundScope & { type: 'ROUND_BEGIN' })
  | (RoundScope & { type: 'HAND_COMMIT'; hand: Hand })
  | (RoundScope & { type: 'AUDIO_READY'; durationMs: number })
  | (RoundScope & { type: 'CUE_SCHEDULE'; cueId: number; startAt: number })
  | (RoundScope & { type: 'CUE_ACK'; cueId: number; accepted: boolean })
  | (RoundScope & { type: 'CUE_START' | 'CUE_CANCEL'; cueId: number })
  | (RoundScope & { type: 'ACTION'; record: ActionRecord })
  | RoundReport
  | (RoundScope & { type: 'ANIMATION_DONE' })
  | (MatchScope & { type: 'MATCH_RESULT'; winner: PlayerId; points: Pair<number>; wins: Pair<number> })
  | (MatchScope & { type: 'REMATCH_READY' })
  | (RoundScope & { type: 'PAUSE_REQUEST' })
  | (RoundScope & { type: 'PAUSE'; pauseId: number })
  | (MatchScope & { type: 'RESUME_READY'; pauseId: number });

const hostOnly = new Set(['SYNC_PING', 'CLOCK_SYNC', 'CHOICE_BEGIN', 'MATCH_START', 'ROUND_BEGIN',
  'CUE_SCHEDULE', 'CUE_START', 'CUE_CANCEL', 'ROUND_RESULT', 'MATCH_RESULT', 'PAUSE']);
const guestOnly = new Set(['SYNC_PONG', 'CUE_ACK']);
const names = new Set([...hostOnly, ...guestOnly, 'GAME_READY', 'MATCH_CHOICE', 'HAND_COMMIT',
  'AUDIO_READY', 'ACTION', 'ANIMATION_DONE', 'REMATCH_READY', 'PAUSE_REQUEST', 'RESUME_READY']);
export function isGameBody(value: { type: string }): value is GameBody { return names.has(value.type); }
const integer = (v: unknown, min = 1, max = 1_000_000): v is number => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
const time = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1e12;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const pair = (v: unknown, validate: (v: unknown) => boolean): boolean => record(v) && validate(v.host) && validate(v.guest);
const target = (v: unknown) => v === 3 || v === 5;
const points = (v: unknown) => integer(v, 0, 5);
const wins = (v: unknown) => integer(v, 0);
const player = (v: unknown) => v === 'host' || v === 'guest';

function roundResult(v: unknown): boolean {
  if (!record(v)) return false;
  if (v.outcome === 'guard' || v.outcome === 'no-point') return v.points === 0 && v.awardedTo === null;
  return ['hit', 'foul-hit', 'foul-guard'].includes(String(v.outcome)) && v.points === 1 && player(v.awardedTo);
}

export function validateGameBody(m: Record<string, unknown>, sender: PlayerId): void {
  const type = String(m.type);
  let valid = names.has(type) && !(hostOnly.has(type) && sender !== 'host') && !(guestOnly.has(type) && sender !== 'guest');
  if ('matchId' in m || !['GAME_READY', 'SYNC_PING', 'SYNC_PONG', 'CLOCK_SYNC'].includes(type)) valid &&= integer(m.matchId);
  if (['ROUND_BEGIN', 'HAND_COMMIT', 'AUDIO_READY', 'CUE_SCHEDULE', 'CUE_ACK', 'CUE_START', 'CUE_CANCEL',
    'ACTION', 'ROUND_RESULT', 'ANIMATION_DONE', 'PAUSE_REQUEST', 'PAUSE'].includes(type))
    valid &&= integer(m.roundId, type.startsWith('PAUSE') ? 0 : 1);
  switch (type) {
    case 'GAME_READY': case 'CHOICE_BEGIN': case 'ROUND_BEGIN': case 'ANIMATION_DONE': case 'REMATCH_READY': case 'PAUSE_REQUEST': break;
    case 'SYNC_PING': valid &&= integer(m.pingId) && time(m.t0); break;
    case 'SYNC_PONG': valid &&= integer(m.pingId) && time(m.t0) && time(m.t1) && time(m.t2); break;
    case 'CLOCK_SYNC': valid &&= typeof m.offsetMs === 'number' && Number.isFinite(m.offsetMs) && Math.abs(m.offsetMs) <= 1e12 && time(m.rttMs) && m.rttMs <= 5000; break;
    case 'MATCH_CHOICE': valid &&= target(m.target); break;
    case 'MATCH_START': valid &&= target(m.target) && pair(m.wins, wins); break;
    case 'HAND_COMMIT': valid &&= isHand(m.hand); break;
    case 'AUDIO_READY': valid &&= time(m.durationMs) && m.durationMs > 0 && m.durationMs <= 30_000; break;
    case 'CUE_SCHEDULE': valid &&= integer(m.cueId) && time(m.startAt); break;
    case 'CUE_ACK': valid &&= integer(m.cueId) && typeof m.accepted === 'boolean'; break;
    case 'CUE_START': case 'CUE_CANCEL': valid &&= integer(m.cueId); break;
    case 'ACTION': valid &&= isActionRecord(m.record); break;
    case 'ROUND_RESULT': valid &&= pair(m.hands, isHand) && pair(m.points, points) && pair(m.wins, wins) &&
      (m.actions === null && m.result === null || pair(m.actions, isActionRecord) && roundResult(m.result)); break;
    case 'MATCH_RESULT': valid &&= player(m.winner) && pair(m.points, points) && pair(m.wins, wins); break;
    case 'PAUSE': case 'RESUME_READY': valid &&= integer(m.pauseId); break;
  }
  if (!valid) throw new Error('対戦メッセージの形式または送信権限が不正です。両方の端末でページを更新して接続し直してください。');
}

export interface GameTransport {
  readonly role: PlayerId;
  send(body: GameBody): boolean;
  subscribe(listener: (body: GameBody) => void): () => void;
  disconnect(message: string): void;
}
