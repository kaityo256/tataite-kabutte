import type { AudioManager } from './audioManager';
import type { BattleState } from '../game/state';

/** 両対戦モードで、確定した結果に一度だけ効果音を対応させる。 */
export class BattleSounds {
  private phase: BattleState['phase'] = 'inactive';

  constructor(private readonly audio: Pick<AudioManager, 'playEffect' | 'stopEffects'>) {}

  update(state: BattleState): void {
    const previous = this.phase;
    this.phase = state.phase;
    if (['inactive', 'paused', 'error'].includes(state.phase)) {
      this.audio.stopEffects();
      return;
    }
    if (state.phase !== 'result' || previous === 'result' || !state.result) return;
    switch (state.result.outcome) {
      case 'hit': void this.audio.playEffect('hammer'); break;
      case 'guard': void this.audio.playEffect('guard'); break;
      case 'foul-hit': case 'foul-guard': void this.audio.playEffect('foul'); break;
    }
    if (state.result.points) void this.audio.playEffect('point', 180);
  }
}
