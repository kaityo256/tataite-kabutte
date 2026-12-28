import { ACTION_LIMIT_MS, SAME_TIME_MS } from '../config';
import type { ActionRecord, Hand, PlayerId, RoundResult, Target } from '../types';

export function judgeRps(a: Hand, b: Hand): -1 | 0 | 1 {
  if (!isHand(a) || !isHand(b)) throw new Error('無効な手です。');
  if (a === b) return 0;
  return { rock: 'scissors', scissors: 'paper', paper: 'rock' }[a] === b ? 1 : -1;
}

export function isHand(value: unknown): value is Hand {
  return value === 'rock' || value === 'scissors' || value === 'paper';
}

export function isActionRecord(value: unknown): value is ActionRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  if (record.action === 'none') return record.reactionMs === null;
  return (record.action === 'attack' || record.action === 'defend') &&
    typeof record.reactionMs === 'number' && Number.isFinite(record.reactionMs) &&
    record.reactionMs >= 0 && record.reactionMs < ACTION_LIMIT_MS;
}

export function chooseTarget(a: Target, b: Target): Target {
  if (![3, 5].includes(a) || ![3, 5].includes(b)) throw new Error('無効な勝負回数です。');
  return Math.min(a, b) as Target;
}

export function judgeActions(
  winner: PlayerId, w: ActionRecord, l: ActionRecord, sameTimeMs = SAME_TIME_MS,
): RoundResult {
  if ((winner !== 'host' && winner !== 'guest') || !isActionRecord(w) || !isActionRecord(l) ||
      !Number.isFinite(sameTimeMs) || sameTimeMs < 0) throw new Error('無効な判定入力です。');
  const point = (outcome: RoundResult['outcome']): RoundResult => ({ outcome, awardedTo: winner, points: 1 });
  if (l.action === 'attack') {
    if (w.action === 'attack' && w.reactionMs + sameTimeMs < l.reactionMs) return point('hit');
    if (w.action === 'defend' && w.reactionMs <= l.reactionMs + sameTimeMs) return point('foul-guard');
    return point('foul-hit');
  }
  if (w.action === 'attack') {
    if (l.action === 'defend' && w.reactionMs + sameTimeMs >= l.reactionMs)
      return { outcome: 'guard', awardedTo: null, points: 0 };
    return point('hit');
  }
  return { outcome: 'no-point', awardedTo: null, points: 0 };
}
