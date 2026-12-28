import QRCode from 'qrcode';
import { MAX_QR_LENGTH } from '../network/signaling';

export async function drawQr(canvas: HTMLCanvasElement, code: string): Promise<void> {
  if (code.length > MAX_QR_LENGTH) throw new Error('接続情報が単一QRに収まりません。');
  await QRCode.toCanvas(canvas, code, {
    errorCorrectionLevel: 'M', margin: 4, width: 720,
    color: { dark: '#000000', light: '#ffffff' },
  });
}
