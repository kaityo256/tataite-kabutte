import jsQR from 'jsqr';

export class Scanner {
  private stream: MediaStream | null = null;
  private generation = 0;
  private raf = 0;

  async start(video: HTMLVideoElement, onCode: (code: string) => void, onError: (message: string) => void): Promise<void> {
    this.stop();
    const generation = this.generation;
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      onError('カメラにはHTTPS（開発時はlocalhost）が必要です。対応ブラウザで開いてください。');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      if (generation !== this.generation) { stream.getTracks().forEach((track) => track.stop()); return; }
      this.stream = stream;
      video.srcObject = stream;
      await video.play();
      if (generation !== this.generation) return;
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('カメラ画像を解析できません。');
      let lastTime = 0;
      const scan = (time: number) => {
        if (generation !== this.generation) return;
        if (time - lastTime >= 160 && video.readyState >= 2 && video.videoWidth) {
          lastTime = time;
          const scale = Math.min(1, 960 / video.videoWidth);
          canvas.width = Math.round(video.videoWidth * scale);
          canvas.height = Math.round(video.videoHeight * scale);
          context.drawImage(video, 0, 0, canvas.width, canvas.height);
          const frame = context.getImageData(0, 0, canvas.width, canvas.height);
          const code = jsQR(frame.data, frame.width, frame.height, { inversionAttempts: 'dontInvert' });
          if (code) { this.stop(); video.srcObject = null; onCode(code.data); return; }
        }
        this.raf = requestAnimationFrame(scan);
      };
      this.raf = requestAnimationFrame(scan);
    } catch (error) {
      if (generation !== this.generation) return;
      this.stop();
      const name = error instanceof DOMException ? error.name : '';
      onError(name === 'NotAllowedError' ? 'カメラの利用が許可されていません。ブラウザの設定を確認してください。'
        : name === 'NotFoundError' ? 'カメラが見つかりません。カメラのある端末を使ってください。'
        : 'カメラを起動できません。他のアプリで使用中でないか確認してください。');
    }
  }

  stop(): void {
    this.generation++;
    cancelAnimationFrame(this.raf);
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
  }
}
