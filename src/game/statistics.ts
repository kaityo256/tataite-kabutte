import type { ActionRecord } from '../types';

/** 自分の確定済みラウンドだけを、再戦をまたいで集計する。 */
export interface ActionStatistics {
  rounds: number;
  correctActions: number;
  reactionCount: number;
  totalReactionMs: number;
}

export const initialStatistics = (): ActionStatistics => ({
  rounds: 0, correctActions: 0, reactionCount: 0, totalReactionMs: 0,
});

export function recordAction(statistics: ActionStatistics, wonRps: boolean, action: ActionRecord): ActionStatistics {
  return {
    rounds: statistics.rounds + 1,
    correctActions: statistics.correctActions + Number(action.action === (wonRps ? 'attack' : 'defend')),
    reactionCount: statistics.reactionCount + Number(action.reactionMs !== null),
    totalReactionMs: statistics.totalReactionMs + (action.reactionMs ?? 0),
  };
}

export function summarizeStatistics(statistics: ActionStatistics): { accuracy: number | null; averageReactionMs: number | null } {
  return {
    accuracy: statistics.rounds ? statistics.correctActions / statistics.rounds * 100 : null,
    averageReactionMs: statistics.reactionCount ? statistics.totalReactionMs / statistics.reactionCount : null,
  };
}
