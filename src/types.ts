export type Hand = 'rock' | 'scissors' | 'paper';
export type Action = 'attack' | 'defend' | 'none';
export type PlayerId = 'host' | 'guest';
export type Target = 3 | 5;
export type ActionRecord =
  | { action: 'attack' | 'defend'; reactionMs: number }
  | { action: 'none'; reactionMs: null };
export type Outcome = 'hit' | 'guard' | 'foul-hit' | 'foul-guard' | 'no-point';
export interface RoundResult {
  outcome: Outcome;
  awardedTo: PlayerId | null;
  points: 0 | 1;
}
export const otherPlayer = (player: PlayerId): PlayerId => player === 'host' ? 'guest' : 'host';
