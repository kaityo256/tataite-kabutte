import type { ActionRecord, Hand, PlayerId, RoundResult, Target } from '../types';
import type { ScoreState } from './score';
import type { CpuDifficulty } from './cpu';
import { initialStatistics, type ActionStatistics } from './statistics';

export type BattlePhase = 'inactive' | 'difficulty' | 'choice' | 'starting' | 'hand' | 'waiting' | 'cue' | 'action' | 'tie' | 'result' | 'finished' | 'paused' | 'error';
/** 描画用は常にhost=自分（右）、guest=相手（左）に正規化する。通信上の役割とは独立。 */
export interface BattleState {
  phase: BattlePhase;
  phaseStartedAt: number;
  round: number;
  score: ScoreState | null;
  statistics: ActionStatistics;
  hand: Hand | null;
  opponentHand: Hand | null;
  action: ActionRecord | null;
  opponentAction: ActionRecord | null;
  actionStartedAt: number | null;
  rpsWinner: PlayerId | null;
  result: RoundResult | null;
  message: string;
  cpuDifficulty?: CpuDifficulty;
  choiceLocked?: boolean;
  rematchLocked?: boolean;
  resumeLocked?: boolean;
}

export interface BattleController {
  readonly snapshot: BattleState;
  start(): void;
  chooseTarget(target: Target): void;
  chooseHand(hand: Hand): void;
  act(action: 'attack' | 'defend'): boolean;
  pause(message?: string): void;
  resume(): void;
  rematch(): void;
  end(): void;
}

export const initialBattle = (): BattleState => ({ phase: 'inactive', phaseStartedAt: 0, round: 0, score: null, statistics: initialStatistics(),
  hand: null, opponentHand: null, action: null, opponentAction: null, actionStartedAt: null,
  rpsWinner: null, result: null, message: '' });
