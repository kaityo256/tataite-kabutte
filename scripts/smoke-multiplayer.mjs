import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { preview } from 'vite';

// 本番ビルド上で実際のRTCPeerConnectionを接続する。カメラ入力だけをQR画像の動画で代替。
const server = await preview({ base: '/tataite-kabutte/', preview: { host: '127.0.0.1', port: 0, open: false } });
const url = `http://127.0.0.1:${server.httpServer.address().port}/tataite-kabutte/`;
const profile = await mkdtemp(join(tmpdir(), 'tkjp-multiplayer-'));
const browser = spawn(process.env.CHROME_BIN || 'google-chrome', [
  '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--remote-debugging-pipe',
  '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
  '--disable-features=WebRtcHideLocalIpsWithMdns', `--user-data-dir=${profile}`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
let sequence = 0, partial = '', diagnostics = '';
const pending = new Map();
const errors = [];
browser.stderr.on('data', (chunk) => { diagnostics = (diagnostics + chunk).slice(-4000); });
browser.stdio[4].on('data', (chunk) => {
  partial += chunk;
  let end;
  while ((end = partial.indexOf('\0')) !== -1) {
    const raw = partial.slice(0, end); partial = partial.slice(end + 1);
    if (!raw) continue;
    const event = JSON.parse(raw);
    if (event.id && pending.has(event.id)) {
      const { resolve, reject, timer } = pending.get(event.id); pending.delete(event.id); clearTimeout(timer);
      event.error ? reject(new Error(JSON.stringify(event.error))) : resolve(event.result);
    }
    if (event.method === 'Runtime.exceptionThrown') errors.push(event.params.exceptionDetails.text);
  }
});
browser.on('error', (error) => {
  for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(error); }
  pending.clear();
});
function cdp(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timeout\n${diagnostics}`)); }, 20_000);
    pending.set(id, { resolve, reject, timer });
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const camera = `
  window.__audioStarts = [];
  const audioBytes = new WeakMap(), audioBuffers = new WeakMap();
  const readBytes = Response.prototype.arrayBuffer;
  Response.prototype.arrayBuffer = async function(...args) {
    const bytes = await readBytes.apply(this, args);
    audioBytes.set(bytes, this.url);
    return bytes;
  };
  const decode = AudioContext.prototype.decodeAudioData;
  AudioContext.prototype.decodeAudioData = async function(...args) {
    const buffer = await decode.apply(this, args);
    audioBuffers.set(buffer, audioBytes.get(args[0]));
    return buffer;
  };
  const createSource = AudioContext.prototype.createBufferSource;
  AudioContext.prototype.createBufferSource = function(...args) {
    const source = createSource.apply(this, args);
    const start = source.start.bind(source);
    source.start = (...params) => {
      start(...params);
      window.__audioStarts.push({ url: audioBuffers.get(source.buffer), duration: source.buffer.duration, state: this.state });
    };
    return source;
  };
  window.__cameraStreams = [];
  window.__peerConnections = [];
  const NativePeer = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends NativePeer {
    constructor(...args) { super(...args); window.__peerConnections.push(this); }
  };
  navigator.mediaDevices.getUserMedia = async () => {
    const image = new Image(); image.src = window.__scanImage; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 720;
    const context = canvas.getContext('2d');
    const draw = () => context.drawImage(image, 0, 0, 720, 720);
    draw();
    const stream = canvas.captureStream(15);
    const timer = setInterval(draw, 60);
    for (const track of stream.getTracks()) { const stop = track.stop.bind(track); track.stop = () => { clearInterval(timer); stop(); }; }
    window.__cameraStreams.push(stream);
    return stream;
  };
`;
async function page() {
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank', newWindow: true });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  await cdp('Runtime.enable', {}, sessionId);
  await cdp('Page.enable', {}, sessionId);
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: camera }, sessionId);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);
  const evaluate = async (expression, userGesture = false) => {
    const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture }, sessionId);
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const until = async (expression, timeout = 20_000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) { if (await evaluate(expression)) return; await delay(25); }
    const state = await evaluate(`({phase:document.querySelector('#battle-view')?.dataset.phase, message:document.querySelector('#test-message')?.textContent,status:document.querySelector('#status')?.textContent,hidden:document.hidden})`);
    throw new Error(`Condition timed out: ${expression}\n${JSON.stringify({ state, errors })}`);
  };
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`, true);
  const phase = (expected) => until(`document.querySelector('#battle-view').dataset.phase === ${JSON.stringify(expected)}`);
  const text = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).textContent`);
  const screenshot = async (name) => {
    const result = await cdp('Page.captureScreenshot', { format: 'png' }, sessionId);
    await writeFile(`test-results/${name}.png`, Buffer.from(result.data, 'base64'));
  };
  await cdp('Page.navigate', { url }, sessionId);
  await until(`!!document.querySelector('#show-qr')`);
  return { evaluate, until, click, phase, text, screenshot };
}
async function pair(host, guest) {
  await host.click('#show-qr');
  await host.until(`!document.querySelector('#qr').hidden`);
  const offer = await host.evaluate(`document.querySelector('#qr').toDataURL()`);
  await guest.evaluate(`window.__scanImage = ${JSON.stringify(offer)}`);
  await guest.click('#scan');
  await guest.until(`document.querySelector('#scan-state').textContent === '完了' && !document.querySelector('#pairing').hidden`);
  await guest.click('#show-qr');
  await guest.until(`!document.querySelector('#qr').hidden`);
  const answer = await guest.evaluate(`document.querySelector('#qr').toDataURL()`);
  await host.click('#qr-view .back');
  await host.evaluate(`window.__scanImage = ${JSON.stringify(answer)}`);
  await host.click('#scan');
  await Promise.all([host.phase('choice'), guest.phase('choice')]);
  for (const p of [host, guest]) {
    assert.equal(await p.evaluate(`window.__cameraStreams.every(s=>s.getTracks().every(t=>t.readyState==='ended'))`), true);
    assert.equal(await p.evaluate(`window.__peerConnections.at(-1).connectionState`), 'connected');
  }
}
async function chooseHands(host, guest, a = 'rock', b = 'scissors') {
  await Promise.all([host.click(`[data-hand="${a}"]`), guest.click(`[data-hand="${b}"]`)]);
  await Promise.all([host.phase('cue'), guest.phase('cue')]);
  for (const p of [host, guest]) assert.equal(await p.text('#test-cpu-hand .hand-name'), '未公開');
}
const both = (a, b, phase) => Promise.all([a.phase(phase), b.phase(phase)]);
try {
  await mkdir('test-results', { recursive: true });
  const host = await page(), guest = await page();
  const reactionSamples = new Map([[host, []], [guest, []]]);
  const rememberReactions = async () => {
    for (const p of [host, guest]) {
      const reaction = (await p.text('#test-self-action')).match(/\((\d+)ms\)/);
      assert.ok(reaction);
      reactionSamples.get(p).push(Number(reaction[1]));
    }
  };
  await pair(host, guest);
  console.log('QR exchange, camera cleanup, DataChannel and automatic match choice: passed');
  await Promise.all([host.click('[data-target="5"]'), guest.click('[data-target="3"]')]);
  await both(host, guest, 'hand');
  assert.equal(await host.text('#test-target'), '3点先取'); assert.equal(await guest.text('#test-target'), '3点先取');
  await chooseHands(host, guest, 'rock', 'rock');
  await both(host, guest, 'tie'); await both(host, guest, 'hand');
  assert.equal(await host.text('#test-self-score'), '0');
  for (const p of [host, guest]) assert.equal(await p.text('#test-accuracy'), '—');
  await chooseHands(host, guest); await both(host, guest, 'action');
  await guest.click('#test-defend'); await delay(180); await host.click('#test-attack');
  await both(host, guest, 'result');
  assert.ok((await host.text('#test-message')).includes('防御成功'));
  await rememberReactions();
  for (const p of [host, guest]) assert.equal(await p.text('#test-accuracy'), '100.0%');
  await both(host, guest, 'hand');
  await chooseHands(host, guest, 'rock', 'paper'); await both(host, guest, 'action');
  await host.click('#test-attack'); await delay(180); await guest.click('#test-defend');
  await both(host, guest, 'result');
  assert.ok((await host.text('#test-message')).includes('反則'));
  await rememberReactions();
  for (const p of [host, guest]) assert.equal(await p.text('#test-accuracy'), '50.0%');
  assert.equal(await host.text('#test-cpu-score'), '1'); assert.equal(await guest.text('#test-self-score'), '1');
  await both(host, guest, 'hand');
  await chooseHands(host, guest); await both(host, guest, 'result');
  assert.ok((await host.text('#test-self-action')).includes('何もしない'));
  assert.ok((await guest.text('#test-self-action')).includes('何もしない'));
  for (const p of [host, guest]) assert.equal(await p.text('#test-accuracy'), '33.3%');
  await both(host, guest, 'hand');
  await chooseHands(host, guest);
  await guest.evaluate(`Object.defineProperty(document,'hidden',{value:true,configurable:true});document.dispatchEvent(new Event('visibilitychange'));`);
  await both(host, guest, 'paused');
  await guest.until(`!document.querySelector('#test-resume').disabled`);
  await host.click('#test-resume'); await delay(300);
  assert.equal(await guest.evaluate(`document.querySelector('#battle-view').dataset.phase`), 'paused');
  await guest.evaluate(`Object.defineProperty(document,'hidden',{value:false,configurable:true});document.dispatchEvent(new Event('visibilitychange'));`);
  await guest.click('#test-resume'); await both(host, guest, 'hand');
  assert.equal(await guest.text('#test-self-score'), '1');
  for (let point = 1; point <= 3; point++) {
    await chooseHands(host, guest); await both(host, guest, 'action');
    await host.click('#test-attack'); await delay(180); await guest.click('#test-defend');
    await both(host, guest, 'result');
    await rememberReactions();
    assert.equal(await host.text('#test-self-score'), String(point));
    assert.equal(await guest.text('#test-cpu-score'), String(point));
    await both(host, guest, point === 3 ? 'finished' : 'hand');
  }
  assert.equal(await host.text('#test-heading'), 'あなたのかち！'); assert.equal(await guest.text('#test-heading'), 'あなたのまけ！');
  assert.ok((await host.text('#test-record')).includes('1勝0敗')); assert.ok((await guest.text('#test-record')).includes('0勝1敗'));
  const averages = new Map();
  for (const p of [host, guest]) {
    assert.equal(await p.text('#test-accuracy'), '66.7%');
    const samples = reactionSamples.get(p);
    const average = await p.text('#test-average-reaction');
    assert.ok(Math.abs(parseInt(average) - samples.reduce((a, b) => a + b, 0) / samples.length) <= 1);
    averages.set(p, average);
  }
  for (const p of [host, guest]) assert.equal(await p.evaluate(`document.querySelector('#test-self-score').getBoundingClientRect().left > document.querySelector('#test-cpu-score').getBoundingClientRect().right + 100`), true);
  await host.screenshot('multiplayer-host'); await guest.screenshot('multiplayer-guest');
  console.log('Natural reveal, tie, guard, foul, timeout, pause/resume, scores and match result: passed');
  for (const p of [host, guest]) {
    const starts = await p.evaluate('window.__audioStarts');
    for (const name of ['select', 'connected', 'hammer', 'guard', 'foul', 'point']) {
      assert.ok(starts.some((sound) => sound.state === 'running' && sound.url.includes('/se/' + name + '.')), `Missing real Web Audio playback: ${name}; starts=${JSON.stringify(starts)}`);
    }
  }
  console.log('All six sound effects decoded and started in both browser audio contexts: passed');
  await host.click('#test-rematch'); await delay(300);
  assert.equal(await guest.evaluate(`document.querySelector('#battle-view').dataset.phase`), 'finished');
  await guest.click('#test-rematch'); await both(host, guest, 'choice');
  await Promise.all([host.click('[data-target="5"]'), guest.click('[data-target="5"]')]);
  await both(host, guest, 'hand');
  assert.equal(await host.text('#test-target'), '5点先取'); assert.equal(await host.text('#test-self-score'), '0');
  assert.ok((await host.text('#test-record')).includes('1勝0敗'));
  for (const p of [host, guest]) {
    assert.equal(await p.text('#test-accuracy'), '66.7%');
    assert.equal(await p.text('#test-average-reaction'), averages.get(p));
  }
  await guest.click('#test-quit');
  for (const p of [host, guest]) await p.until(`!document.querySelector('#pairing').hidden`);
  await pair(host, guest);
  assert.ok((await host.text('#test-record')).includes('0勝0敗'));
  for (const p of [host, guest]) {
    assert.equal(await p.text('#test-accuracy'), '—');
    assert.equal(await p.text('#test-average-reaction'), '—');
  }
  await host.evaluate(`window.__peerConnections.at(-1).close()`);
  for (const p of [host, guest]) await p.until(`!document.querySelector('#pairing').hidden && document.querySelector('#status').classList.contains('error')`);
  assert.equal(await host.text('#test-play'), 'ひとりで遊ぶ');
  for (const [difficulty, label] of [['easy', 'よわい'], ['normal', 'そこそこつよい'], ['hard', 'つよい']]) {
    await host.evaluate('Math.random = () => 0; window.__audioStarts = []');
    await host.click('#test-play'); await host.phase('difficulty');
    assert.equal(await host.text('#test-accuracy'), '—');
    assert.equal(await host.text('#test-average-reaction'), '—');
    assert.equal(await host.text('#test-heading'), 'ひとりで遊ぶ');
    assert.equal(await host.evaluate(`document.activeElement.dataset.difficulty`), 'easy');
    assert.deepEqual(await host.evaluate(`Array.from(document.querySelectorAll('[data-difficulty]'), button => button.textContent)`), ['よわい', 'そこそこつよい', 'つよい']);
    await host.screenshot(`solo-${difficulty}-choice`);
    await host.click(`[data-difficulty="${difficulty}"]`); await host.phase('choice');
    assert.equal(await host.text('#test-note'), `CPUレベル:${label}`);
    await host.click('[data-target="3"]'); await host.phase('hand');
    assert.equal(await host.text('#test-opponent-name'), label);
    await host.click('[data-hand="scissors"]'); await host.phase('action');
    await host.click('#test-defend'); await host.phase('result');
    assert.ok((await host.text('#test-message')).includes('防御成功'));
    assert.ok((await host.text('#test-cpu-action')).includes('攻撃 (500ms)'));
    assert.equal(await host.text('#test-accuracy'), '100.0%');
    assert.equal(await host.text('#test-average-reaction'), (await host.text('#test-self-action')).match(/\((\d+ms)\)/)[1]);
    const localSounds = await host.evaluate('window.__audioStarts');
    assert.ok(localSounds.some((sound) => sound.url.includes('/se/select.')));
    assert.ok(localSounds.some((sound) => sound.url.includes('/se/guard.')));
    await host.screenshot(`solo-${difficulty}-result`);
    await host.phase('hand');
    await host.click('[data-hand="rock"]'); await host.phase('cue'); await host.click('#test-quit');
    await host.until(`!document.querySelector('#pairing').hidden`);
  }
  assert.equal(await host.evaluate(`document.documentElement.scrollWidth <= innerWidth`), true);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ realWebRTC: 'passed', rematch: 'passed', endAndClear: 'passed', rePair: 'passed', disconnect: 'passed', soloDifficulties: 'easy, normal, hard passed', errors, screenshots: 'test-results/' }, null, 2));
} finally {
  for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(new Error('Browser closing')); }
  pending.clear(); browser.kill();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
