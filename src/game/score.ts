import type { PlayerId, RoundResult, Target } from '../types';
import { otherPlayer } from '../types';

export interface ScoreState {
  target: Target;
  points: Record<PlayerId, number>;
  wins: Record<PlayerId, number>;
  settledRounds: readonly string[];
  winner: PlayerId | null;
}

export function newMatch(target: Target, previous?: ScoreState): ScoreState {
  if (target !== 3 && target !== 5) throw new Error('無効な目標点です。');
  return { target, points: { host: 0, guest: 0 }, wins: { ...(previous?.wins ?? { host: 0, guest: 0 }) }, settledRounds: [], winner: null };
}

export function applyResult(state: ScoreState, roundId: string, result: RoundResult): ScoreState {
  if (state.winner || state.settledRounds.includes(roundId)) return state;
  if (!roundId || !['hit', 'guard', 'foul-hit', 'foul-guard', 'no-point'].includes(result.outcome) ||
      (result.points === 1
        ? !['host', 'guest'].includes(result.awardedTo ?? '') || !['hit', 'foul-hit', 'foul-guard'].includes(result.outcome)
        : result.points !== 0 || result.awardedTo !== null || !['guard', 'no-point'].includes(result.outcome)))
    throw new Error('無効な得点です。');
  const points = { ...state.points };
  if (result.awardedTo) points[result.awardedTo] += result.points;
  const winner = points.host >= state.target ? 'host' : points.guest >= state.target ? 'guest' : null;
  const wins = { ...state.wins };
  if (winner) wins[winner]++;
  return { ...state, points, wins, winner, settledRounds: [...state.settledRounds, roundId] };
}

export function recordFor(state: ScoreState, player: PlayerId): { wins: number; losses: number } {
  return { wins: state.wins[player], losses: state.wins[otherPlayer(player)] };
}
