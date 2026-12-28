import type { BattleState } from '../game/state';
import type { PlayerId } from '../types';

type Pose = 'idle' | 'janken' | 'hammer' | 'attack' | 'defend' | 'hit' | 'angry' | 'celebrate' | 'sad';

/** 得点の確定結果だけを参照して描画する。描画からゲーム状態を変更しない。 */
export class BattleRenderer {
  constructor(private readonly canvas: HTMLCanvasElement) {}

  draw(state: BattleState, now: number): void {
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    const ratio = Math.min(devicePixelRatio || 1, 3);
    const width = 480, height = 215;
    const pixelWidth = Math.round(width * ratio), pixelHeight = Math.round(height * ratio);
    if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) {
      this.canvas.width = pixelWidth; this.canvas.height = pixelHeight;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = '#ded8c9'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(20, 195); ctx.lineTo(460, 195); ctx.stroke();
    const elapsed = (now - state.phaseStartedAt) / 1000;
    for (const [player, x, facing, color] of [
      ['guest', 125, 1, '#e76a46'], ['host', 355, -1, '#258e8b'],
    ] as const) this.figure(ctx, x, facing, color, this.pose(state, player, elapsed), elapsed, now / 1000);
    ctx.textAlign = 'center'; ctx.fillStyle = '#a26917'; ctx.font = 'bold 22px sans-serif';
    ctx.fillText(state.phase === 'tie' ? 'あいこ' : 'VS', 240, 105);
    if (state.result?.points && (state.phase === 'result' || state.phase === 'finished')) {
      ctx.fillStyle = state.result.awardedTo === 'host' ? '#176e65' : '#bd4829';
      ctx.font = 'bold 24px sans-serif'; ctx.fillText('+1', state.result.awardedTo === 'host' ? 355 : 125, 25);
    }
  }

  private pose(state: BattleState, player: PlayerId, elapsed: number): Pose {
    if (state.phase === 'finished') return state.score?.winner === player ? 'celebrate' : 'sad';
    if (state.phase === 'cue') return 'janken';
    if (state.phase === 'action' && player === 'host') {
      if (state.action?.action === 'defend') return 'defend';
      if (state.action?.action === 'attack') return 'hammer';
    }
    if (state.phase !== 'result' || !state.result) return 'idle';
    const winner = state.rpsWinner;
    switch (state.result.outcome) {
      case 'hit': return player === winner ? 'attack' : 'hit';
      case 'guard': return player === winner ? 'attack' : 'defend';
      case 'foul-hit': return player !== winner ? 'attack' : elapsed < 0.7 ? 'hit' : 'angry';
      case 'foul-guard': return player !== winner ? 'attack' : elapsed < 0.7 ? 'defend' : 'angry';
      case 'no-point': return (player === 'host' ? state.action : state.opponentAction)?.action === 'defend' ? 'defend' : 'idle';
    }
  }

  private figure(ctx: CanvasRenderingContext2D, x: number, facing: number, color: string, pose: Pose, elapsed: number, time: number): void {
    ctx.save(); ctx.translate(x, pose === 'celebrate' ? -Math.abs(Math.sin(time * 7)) * 14 : 0); ctx.scale(facing, 1);
    const droop = pose === 'sad' || pose === 'hit' ? 8 : 0;
    ctx.strokeStyle = '#263d42'; ctx.lineWidth = 6;
    ctx.beginPath(); ctx.arc(0, 67 + droop, 23, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, 90 + droop); ctx.lineTo(0, 143);
    ctx.moveTo(0, 143); ctx.lineTo(-25, 190); ctx.moveTo(0, 143); ctx.lineTo(29, 190); ctx.stroke();
    const up = pose === 'celebrate';
    const reach = pose === 'janken' ? Math.sin(time * 12) * 12 : 0;
    ctx.beginPath(); ctx.moveTo(0, 102); ctx.lineTo(-28, up ? 72 : 125);
    ctx.moveTo(0, 103); ctx.lineTo(30, up ? 70 : 119 + reach); ctx.lineTo(50, up ? 55 : 99 + reach); ctx.stroke();
    ctx.fillStyle = '#263d42'; ctx.beginPath(); ctx.arc(8, 63 + droop, 2.8, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = 2; ctx.beginPath();
    if (pose === 'sad' || pose === 'hit') { ctx.moveTo(4, 77 + droop); ctx.quadraticCurveTo(11, 69 + droop, 17, 77 + droop); }
    else { ctx.arc(9, 71 + droop, 7, 0.15, 1.6); }
    ctx.stroke();
    if (pose === 'defend') {
      ctx.fillStyle = '#258e8b'; ctx.beginPath(); ctx.arc(0, 56, 29, Math.PI, Math.PI * 2); ctx.fill(); ctx.fillRect(-34, 52, 68, 7);
    }
    if (pose === 'hammer' || pose === 'attack') {
      ctx.save(); ctx.translate(48, 99);
      const swing = pose === 'attack' ? Math.sin(Math.min(elapsed / 0.5, 1) * Math.PI / 2) : 0;
      ctx.rotate(swing * 1.6 - 0.3);
      ctx.strokeStyle = '#9b663c'; ctx.lineWidth = 7; ctx.beginPath(); ctx.moveTo(0, 5); ctx.lineTo(6, -48); ctx.stroke();
      ctx.fillStyle = color; ctx.fillRect(-20, -65, 52, 25); ctx.restore();
    }
    if (pose === 'angry') {
      ctx.strokeStyle = '#d44a2b'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(-30, 37); ctx.lineTo(-23, 44); ctx.moveTo(-30, 44); ctx.lineTo(-23, 37); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(4, 56); ctx.lineTo(15, 60); ctx.stroke();
    }
    if (pose === 'hit') {
      ctx.strokeStyle = '#e7a93f'; ctx.lineWidth = 3;
      for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.moveTo(-18 + i * 16, 25); ctx.lineTo(-21 + i * 16, 36); ctx.stroke(); }
    }
    ctx.restore();
  }
}
