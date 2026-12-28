import './style.css';
import { Peer, errorText, type PairingState } from './network/peer';
import { drawQr } from './qr/generator';
import { Scanner } from './qr/scanner';
import { AudioManager } from './audio/audioManager';
import { TestPlayView } from './ui/testPlay';
import siteQrUrl from '../qrcode.png';

const app = document.querySelector<HTMLElement>('#app')!;
app.innerHTML = `
  <header><span class="eyebrow">スマホを向かい合わせて、いざ勝負。</span>
    <h1>たたいて かぶって<br><span>ジャンケンポン！</span></h1>
    <span class="badge">接続テスト版 · Phase 1</span>
  </header>
  <canvas id="stage" aria-label="ハンマーとヘルメットを持った、向かい合う2人の棒人間"></canvas>
  <section id="pairing" aria-label="ペアリング">
    <p class="step">目の前の相手と、QRを1回ずつ交換</p>
    <button id="scan" class="primary"><span id="scanned" aria-hidden="true">○</span><span>相手をスキャンする</span><span id="scan-state" class="button-state">未完了</span></button>
    <button id="show-qr"><span id="self-read" aria-hidden="true">○</span><span>自分をスキャンしてもらう</span><span id="qr-state" class="button-state">未完了</span></button>
    <p class="hint">片方がQRを見せる → 相手が読む → 役割を交代</p>
    <button id="test-play" class="test-play-button" aria-description="1台で、ランダムな相手と遊べます">テストプレイ</button>
  </section>
  <section id="qr-view" hidden aria-label="接続用QRコード">
    <h2>このQRを相手に見せてください</h2>
    <div id="qr-box"><canvas id="qr" aria-label="相手がゲーム内カメラで読み取る接続用QRコード" hidden></canvas><p id="qr-wait">接続情報を準備しています…</p></div>
    <p class="hint">読み取り後は「戻る」から相手のQRをスキャン。</p>
    <button class="back">戻る</button>
  </section>
  <section id="camera-view" hidden aria-label="QRスキャン">
    <h2>相手のQRを枠内に映してください</h2>
    <video id="camera" autoplay playsinline muted aria-label="QR読み取り用カメラ"></video>
    <p id="camera-error" role="alert"></p>
    <button id="retry-camera" hidden>もう一度スキャンする</button>
    <button class="back">戻る</button>
  </section>
  <section id="connected" hidden aria-label="双方向の接続確認">
    <h2>つながりました！</h2>
    <p>両方の端末で、下のボタンを押してください。</p>
    <button id="test-send" class="primary">確認メッセージを送る</button>
    <ul class="checks"><li id="test-out">○ 自分 → 相手：未確認</li><li id="test-in">○ 相手 → 自分：未確認</li></ul>
    <p id="verified" hidden>双方向の通信を確認できました。<br>対戦機能は次の開発フェーズで追加します。</p>
    <button id="end">接続を終了する</button>
  </section>
  <section id="test-play-view" hidden aria-label="ランダムな相手とのテストプレイ"></section>
  <section id="audio-controls" aria-label="掛け声の試聴">
    <div class="audio-buttons"><button id="cue-play">掛け声を聴く</button><button id="cue-stop" hidden>停止</button></div>
    <label class="volume-control" for="cue-volume">音量 <input id="cue-volume" type="range" min="0" max="100" value="80" aria-valuetext="80%" /></label>
    <p id="audio-status" class="hint" role="status" aria-live="polite">VOICEVOX:春日部つむぎ</p>
  </section>
  <p id="status" role="status" aria-live="polite"></p>
  <footer><p id="network-note">同じWi-Fiでお試しください。端末間通信が禁止されたネットワークでは接続できません。</p>
    <div class="footer-actions"><button id="reset" class="text-button">接続をやり直す</button><div class="footer-links"><button id="credits-open" class="text-button">クレジット</button><button id="site-qr-open" class="text-button">このサイトのQRコード</button></div></div>
  </footer>
  <dialog id="credits" aria-labelledby="credits-title">
    <h2 id="credits-title">クレジット</h2>
    <p>掛け声は「掛け声を聴く」から試聴できます。</p>
    <p>掛け声：<strong>VOICEVOX:春日部つむぎ</strong><br><a href="https://voicevox.hiroshiba.jp/product/kasukabe_tsumugi/" target="_blank" rel="noopener noreferrer">提供元</a> · <a href="https://voicevox.hiroshiba.jp/term/" target="_blank" rel="noopener noreferrer">VOICEVOX利用規約</a> · <a href="https://tsumugi-official.studio.site/rule" target="_blank" rel="noopener noreferrer">春日部つむぎ利用規約</a></p>
    <p>効果音：<a href="https://www.kenney.nl/assets/interface-sounds" target="_blank" rel="noopener noreferrer">Kenney – Interface Sounds</a>を利用予定。素材未取得・付属ライセンス未確認。</p>
    <p>QR生成：qrcode / MIT<br>QR読み取り：jsQR / Apache-2.0<br>圧縮：pako / MIT・Zlib</p>
    <p><a href="${import.meta.env.BASE_URL}assets/CREDITS.md" target="_blank" rel="noopener noreferrer">ライブラリの出典と素材の配置状況</a></p>
    <button id="credits-close" autofocus>閉じる</button>
  </dialog>
  <dialog id="site-qr" aria-labelledby="site-qr-title" aria-describedby="site-qr-description">
    <h2 id="site-qr-title">このサイトのQRコード</h2>
    <p id="site-qr-description">別の端末で読み取ると、このサイトを開けます。</p>
    <div class="site-qr-frame"><img id="site-qr-image" src="${siteQrUrl}" width="512" height="512" alt="このサイトを開くQRコード" /></div>
    <button id="site-qr-close" autofocus>閉じる</button>
  </dialog>`;

function element<T extends HTMLElement>(selector: string): T { return app.querySelector<T>(selector)!; }
const scanner = new Scanner();
const video = element<HTMLVideoElement>('#camera');
const qrCanvas = element<HTMLCanvasElement>('#qr');
let view: 'pairing' | 'qr-view' | 'camera-view' | 'connected' | 'test-play-view' = 'pairing';
let testPlay: TestPlayView | null = null;
let lastQr: string | null = null;
let uiGeneration = 0;
let qrGeneration = 0;
let previewGeneration = 0;
let previewing = false;
const cuePlay = element<HTMLButtonElement>('#cue-play');
const cueStop = element<HTMLButtonElement>('#cue-stop');
const audioStatus = element('#audio-status');
const audio = new AudioManager(import.meta.env.BASE_URL, (state) => {
  if (!previewing) return;
  if (state === 'loading') audioStatus.textContent = '掛け声を読み込んでいます…';
  if (state === 'playing') audioStatus.textContent = '再生中 · VOICEVOX:春日部つむぎ';
}, () => {
  if (view === 'test-play-view') testPlay?.pause('音声が中断されました。このラウンドは無得点でやり直します。');
  else stopPreview('音声が中断されました。もう一度「掛け声を聴く」を押してください。');
});

function stopPreview(message = '再生を停止しました。'): void {
  previewGeneration++;
  audio.stop();
  if (previewing) audioStatus.textContent = message;
  previewing = false;
  cuePlay.disabled = false;
  cueStop.hidden = true;
}

function show(next: typeof view): void {
  if (view === 'test-play-view' && next !== view) testPlay?.close();
  if (next !== view) stopPreview();
  scanner.stop();
  video.srcObject = null;
  view = next;
  for (const name of ['pairing', 'qr-view', 'camera-view', 'connected', 'test-play-view']) element(`#${name}`).hidden = name !== next;
  element('#stage').hidden = next === 'qr-view' || next === 'camera-view' || next === 'test-play-view';
  element('#audio-controls').hidden = next === 'qr-view' || next === 'camera-view';
  app.classList.toggle('testing', next === 'test-play-view');
  element('#status').hidden = next === 'test-play-view';
  element('footer').hidden = next === 'test-play-view';
  const heading = element<HTMLElement>(`#${next} h2`);
  if (heading) { heading.tabIndex = -1; heading.focus(); }
}

function render(state: PairingState): void {
  if (view === 'test-play-view') return;
  if (['idle', 'error', 'ending'].includes(state.phase) && previewing) stopPreview();
  element('#status').textContent = state.message;
  element('#status').classList.toggle('error', state.phase === 'error');
  element('#scanned').textContent = state.scanned ? '✓' : '○';
  element('#scan-state').textContent = state.scanned ? '完了' : '未完了';
  element('#self-read').textContent = state.selfRead ? '✓' : '○';
  element('#qr-state').textContent = state.selfRead ? '完了' : state.qr ? '読み取り待ち' : '未完了';
  const busy = ['preparing', 'connecting', 'ending'].includes(state.phase);
  element<HTMLButtonElement>('#scan').disabled = busy || state.scanned;
  element<HTMLButtonElement>('#show-qr').disabled = busy && !state.qr;
  element<HTMLButtonElement>('#test-send').disabled = state.testSent || state.phase !== 'connected';
  element('#test-out').textContent = state.testConfirmed ? '✓ 自分 → 相手：受信確認済み' : state.testSent ? '○ 自分 → 相手：応答待ち' : '○ 自分 → 相手：未確認';
  element('#test-in').textContent = state.testReceived ? '✓ 相手 → 自分：受信確認済み' : '○ 相手 → 自分：未確認';
  element('#verified').hidden = !(state.testConfirmed && state.testReceived);
  if (state.qr && lastQr !== state.qr) {
    lastQr = state.qr;
    const generation = qrGeneration;
    const qr = state.qr;
    // 切替中の古い非同期描画が、新しいQRを上書きしないよう別Canvasで作る。
    const buffer = document.createElement('canvas');
    void drawQr(buffer, qr).then(() => {
      if (generation !== qrGeneration || peer.state.qr !== qr) return;
      qrCanvas.width = buffer.width;
      qrCanvas.height = buffer.height;
      qrCanvas.getContext('2d')!.drawImage(buffer, 0, 0);
      qrCanvas.hidden = false;
      element('#qr-wait').hidden = true;
    }).catch((error: unknown) => {
      if (generation === qrGeneration) { peer.reset(); element('#status').textContent = errorText(error); }
    });
  }
  if (state.phase === 'connected' && view !== 'connected') show('connected');
  if (state.phase === 'error' || state.phase === 'idle') {
    uiGeneration++;
    qrGeneration++;
    lastQr = null;
    qrCanvas.hidden = true;
    qrCanvas.width = qrCanvas.height = 0;
    element('#qr-wait').hidden = false;
    if (view !== 'pairing') show('pairing');
  }
}

const peer = new Peer(render);
render(peer.state);
testPlay = new TestPlayView(element('#test-play-view'), audio, () => {
  show('pairing');
  render(peer.state);
});
element('#test-play').addEventListener('click', () => {
  stopPreview();
  peer.reset();
  show('test-play-view');
  testPlay!.open();
});

async function startCamera(): Promise<void> {
  show('camera-view');
  element('#camera-error').textContent = '';
  element('#retry-camera').hidden = true;
  const generation = ++uiGeneration;
  await scanner.start(video, (code) => {
    void peer.acceptQr(code).then(() => {
      if (generation === uiGeneration && view === 'camera-view') show('pairing');
    }).catch((error: unknown) => {
      if (generation !== uiGeneration) return;
      element('#camera-error').textContent = errorText(error);
      element('#retry-camera').hidden = false;
    });
  }, (message) => {
    if (generation !== uiGeneration) return;
    element('#camera-error').textContent = message;
    element('#retry-camera').hidden = false;
  });
}

element('#scan').addEventListener('click', () => { void startCamera(); });
element('#retry-camera').addEventListener('click', () => { void startCamera(); });
element('#show-qr').addEventListener('click', () => {
  if (peer.state.phase === 'error') peer.reset();
  show('qr-view');
  void peer.prepareQr();
});
app.querySelectorAll<HTMLButtonElement>('.back').forEach((button) => button.addEventListener('click', () => {
  ++uiGeneration;
  show('pairing');
}));
element('#reset').addEventListener('click', () => { stopPreview(); peer.end(); });
element('#end').addEventListener('click', () => { stopPreview(); peer.end(); });
element('#test-send').addEventListener('click', () => peer.sendTest());
cuePlay.addEventListener('click', () => {
  if (previewing) return;
  const generation = ++previewGeneration;
  previewing = true;
  cuePlay.disabled = true;
  cueStop.hidden = false;
  audioStatus.textContent = '音声を準備しています…';
  void audio.playCue().then((result) => {
    if (generation === previewGeneration) audioStatus.textContent = result === 'ended' ? '再生が終わりました。' : '再生を停止しました。';
  }).catch((error: unknown) => {
    if (generation === previewGeneration) audioStatus.textContent = errorText(error);
  }).finally(() => {
    if (generation !== previewGeneration) return;
    previewing = false;
    cuePlay.disabled = false;
    cueStop.hidden = true;
  });
});
cueStop.addEventListener('click', () => stopPreview());
element<HTMLInputElement>('#cue-volume').addEventListener('input', (event) => {
  const input = event.currentTarget as HTMLInputElement;
  audio.setVolume(input.valueAsNumber / 100);
  input.setAttribute('aria-valuetext', `${input.value}%`);
});
for (const name of ['credits', 'site-qr']) {
  const dialog = element<HTMLDialogElement>(`#${name}`);
  element(`#${name}-open`).addEventListener('click', () => {
    stopPreview(); scanner.stop(); video.srcObject = null; dialog.showModal();
  });
  element(`#${name}-close`).addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => { if (view === 'camera-view') void startCamera(); });
}
window.addEventListener('pagehide', () => {
  if (view === 'test-play-view') show('pairing');
  stopPreview(); audio.dispose(); scanner.stop(); peer.reset();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (view === 'test-play-view') testPlay?.pause();
    stopPreview();
    scanner.stop();
    video.srcObject = null;
    if (view === 'camera-view') show('pairing');
  }
});

// タイトルの静止画。テストプレイの描画はanimation/testRendererで管理する。
function drawStage(): void {
  const canvas = element<HTMLCanvasElement>('#stage');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const width = 520, height = 190;
  const ratio = Math.min(devicePixelRatio || 1, 3);
  canvas.width = width * ratio; canvas.height = height * ratio;
  ctx.scale(ratio, ratio);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.strokeStyle = '#ded8c9'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(25, 172); ctx.lineTo(495, 172); ctx.stroke();
  for (const [x, direction, color] of [[150, 1, '#e76a46'], [370, -1, '#258e8b']] as const) {
    ctx.save(); ctx.translate(x, 0); ctx.scale(direction, 1);
    ctx.strokeStyle = '#263d42'; ctx.lineWidth = 6;
    ctx.beginPath(); ctx.arc(0, 59, 23, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, 82); ctx.lineTo(0, 125); ctx.moveTo(0, 94); ctx.lineTo(31, 113); ctx.lineTo(52, 92);
    ctx.moveTo(0, 96); ctx.lineTo(-27, 114); ctx.moveTo(0, 125); ctx.lineTo(-25, 168); ctx.moveTo(0, 125); ctx.lineTo(29, 168); ctx.stroke();
    ctx.fillStyle = '#263d42'; ctx.beginPath(); ctx.arc(8, 55, 2.8, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(9, 63, 7, 0.15, 1.6); ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = color;
    if (direction === 1) {
      ctx.strokeStyle = '#9b663c'; ctx.lineWidth = 7; ctx.beginPath(); ctx.moveTo(52, 97); ctx.lineTo(59, 54); ctx.stroke();
      ctx.save(); ctx.translate(60, 48); ctx.rotate(0.15); ctx.fillRect(-25, -12, 50, 24); ctx.restore();
    } else {
      ctx.beginPath(); ctx.arc(1, 48, 28, Math.PI, Math.PI * 2); ctx.fill(); ctx.fillRect(-33, 44, 66, 7);
    }
    ctx.restore();
  }
  ctx.fillStyle = '#e7a93f'; ctx.font = 'bold 24px sans-serif'; ctx.textAlign = 'center'; ctx.fillText('VS', 260, 105);
}
drawStage();
