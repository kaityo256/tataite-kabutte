import type { Action } from '../types';

export type CpuDifficulty = 'easy' | 'normal' | 'hard';
export type CpuAction = Exclude<Action, 'none'>;
export type RandomSource = () => number;
/** 有限・非負のミリ秒を返す。分布を変える場合は難易度別にこの関数を差し替える。 */
export type ReactionTimeSampler = (random: RandomSource) => number;

export interface CpuProfile {
  label: string;
  description: string;
  chooseAction: (wonRps: boolean, roll: number) => CpuAction;
  sampleReactionMs: ReactionTimeSampler;
}

export function uniformReactionTime(minMs: number, maxMs: number): ReactionTimeSampler {
  if (!Number.isFinite(minMs) || !Number.isFinite(maxMs) || minMs < 0 || maxMs < minMs) {
    throw new Error('反応時間の範囲が不正です。');
  }
  return (random) => minMs + random() * (maxMs - minMs);
}

const correctActionWithProbability = (probability: number): CpuProfile['chooseAction'] => (wonRps, roll) => {
  const correct = wonRps ? 'attack' : 'defend';
  return roll < probability ? correct : correct === 'attack' ? 'defend' : 'attack';
};

// 行動の正確さと反応時間の分布は独立。将来は難易度ごとに別のsamplerを指定できる。
export const CPU_PROFILES: Readonly<Record<CpuDifficulty, CpuProfile>> = {
  easy: {
    label: 'よわい', description: '攻撃・防御をランダムに選びます。',
    chooseAction: (_wonRps, roll) => roll < 0.5 ? 'attack' : 'defend',
    sampleReactionMs: uniformReactionTime(500, 1500),
  },
  normal: {
    label: 'そこそこつよい', description: '3回に2回の確率で正しい行動を選びます。',
    chooseAction: correctActionWithProbability(2 / 3),
    sampleReactionMs: uniformReactionTime(500, 1500),
  },
  hard: {
    label: 'つよい', description: '必ず正しい行動を選びます。',
    chooseAction: correctActionWithProbability(1),
    sampleReactionMs: uniformReactionTime(500, 1500),
  },
};

export function isCpuDifficulty(value: unknown): value is CpuDifficulty {
  return value === 'easy' || value === 'normal' || value === 'hard';
}
