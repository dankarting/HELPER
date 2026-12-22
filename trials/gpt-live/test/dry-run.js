// Dry end-to-end test: real browser WebRTC against a mock GPT-Live peer. No key, no money.
'use strict';
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const SRC = path.join(__dirname, '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'glt-'));
for (const f of ['server.js', 'index.html']) fs.copyFileSync(path.join(SRC, f), path.join(work, f));

// Fake mic: 0.5 s silence, 1.2 s "speech" tone, 6 s silence (Chrome loops it).
function wav(file) {
  const sr = 16000, secs = 7.7, n = Math.floor(sr * secs), buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) { const t = i / sr; const v = t > 0.5 && t < 1.7 ? Math.sin(2 * Math.PI * 300 * t) * 0.5 : 0; buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2); }
  fs.writeFileSync(file, buf);
}
const micFile = path.join(work, 'mic.wav'); wav(micFile);

const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${extra}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function start(cmd, args, env = {}) {
  const p = spawn(cmd, args, { cwd: work, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (d) => process.env.VERBOSE && process.stdout.write('[' + path.basename(args[0]) + '] ' + d));
  p.stderr.on('data', (d) => process.stdout.write('[' + path.basename(args[0]) + ' ERR] ' + d));
  return p;
}

(async () => {
  const mock = start('node', [path.join(__dirname, 'mock-openai.js')]);
  const srv = start('node', ['server.js', '--mock']);
  await sleep(800);
  const browser = await chromium.launch({ args: [
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${micFile}`,
    '--auto-accept-this-tab-capture', '--autoplay-policy=no-user-gesture-required',
  ] });
  const ctx = await browser.newContext();
  await ctx.grantPermissions(['microphone']);
  const peer = await ctx.newPage(); await peer.goto('http://127.0.0.1:8790/peer');
  const board = await ctx.newPage();
  board.on('console', (m) => process.env.VERBOSE && console.log('[board]', m.text()));
  board.on('pageerror', (e) => console.log('[board pageerror]', e.message));
  await board.goto('http://localhost:8787/');
  const budget0 = await board.evaluate(async () => (await fetch('/api/budget')).json());
  check('budget endpoint, nothing spent at start', budget0.spentUsd === 0 && budget0.capUsd === 2, JSON.stringify(budget0));

  const panelP = ctx.waitForEvent('page');
  await board.click('#start');
  const panel = await panelP; await panel.waitForLoadState();
  await board.waitForFunction(() => document.getElementById('status').textContent.includes('מחובר'), null, { timeout: 20000 });
  check('connected, session.started received', true);

  const sent = (await (await fetch('http://127.0.0.1:8790/received')).json())[0];
  check('session body: gpt-live-1.2 + responses delegation + 4 dry tools',
    sent.session.model === 'gpt-live-1.2' && sent.session.delegation.type === 'responses' && sent.session.delegation.responses.tools.length === 4);
  check('offer carries video (m=video, H264)', /m=video/.test(sent.transport.sdp) && /H264/i.test(sent.transport.sdp));
  check('API key never reaches the page', !(await board.content()).includes('mock-key'));
  // Tab capture sends frames when the page changes, so change it and count new frames.
  const f0 = await peer.evaluate(() => window.videoFrames);
  await board.evaluate(() => { const p = document.getElementById('popup'); let n = 0; const iv = setInterval(() => { p.classList.toggle('show'); if (++n >= 6) { clearInterval(iv); p.classList.remove('show'); } }, 150); });
  await sleep(1500);
  const frames = (await peer.evaluate(() => window.videoFrames)) - f0;
  check('peer receives screen changes as live video', frames >= 3, `(${frames} new frames)`);
  const vw = await peer.evaluate(() => window.videoEl && window.videoEl.videoWidth);
  check('video has a real size', vw > 300, `(${vw}px wide)`);

  // Panel must show the ask; board must NOT contain the ask text (it would let the model read instead of hear).
  await panel.click('#bNext');
  await sleep(200);
  const ask1 = await panel.textContent('#pAsk');
  check('panel shows ask 1', ask1.includes('מה אתה רואה'));
  check('shared board does not show the ask text', !(await board.textContent('body')).includes('מה אתה רואה'));

  const waitTurn = () => board.waitForFunction(() => window.__trial.A.pendingTurn === true, null, { timeout: 12000 });
  // Ask 1: mic speech ends -> model speaks 400 ms later.
  await waitTurn();
  await sleep(400);
  await peer.evaluate(() => { emit({ type: 'session.input_transcript.delta', delta: 'שלום, מה אתה רואה על המסך?' }); speak(900); emit({ type: 'session.output_transcript.delta', delta: 'אני רואה לוח עם כפתורים.' }); });
  await sleep(1200);
  let r1 = await board.evaluate(() => window.__trial.S.results[0]);
  check('first-sound latency measured', r1.firstSoundMs.length === 1 && r1.firstSoundMs[0] > 300 && r1.firstSoundMs[0] < 1500, `(${r1.firstSoundMs[0]} ms, injected ~400 + audio path)`);
  check('heard text recorded', r1.heard.includes('מה אתה רואה'));
  await panel.click('#bOk');

  // Ask 2: read green button.
  await panel.click('#bNext');
  await peer.evaluate(() => emit({ type: 'session.output_transcript.delta', delta: 'כתוב עליו שלח.' }));
  // Ask 3: click save -> backend function call with the right cell.
  await panel.click('#bNext');
  await waitTurn();
  await peer.evaluate(() => {
    emit({ type: 'session.delegation.created', delegation: { id: 'del_1', type: 'delegation', target: 'responses' }, response_id: 'resp_1' });
    emit({ type: 'response.event', delegation_id: 'del_1', event: { type: 'response.created', response: { id: 'resp_1' } } });
    emit({ type: 'response.event', delegation_id: 'del_1', event: { type: 'response.output_item.done', response_id: 'resp_1', item: { type: 'function_call', call_id: 'call_1', name: 'click', arguments: JSON.stringify({ target: 'שמור', cell: 'C2' }) } } });
    emit({ type: 'response.event', delegation_id: 'del_1', event: { type: 'response.completed', response: { id: 'resp_1', usage: { input_tokens: 9000, output_tokens: 40 } } } });
  });
  await sleep(400);
  const ce = await peer.evaluate(() => window.clientEvents);
  check('dry tool result sent back (function_call_output)', ce.some((e) => e.type === 'response.item.create' && e.item.call_id === 'call_1' && e.item.type === 'function_call_output'));
  check('backend continued once (response.create)', ce.filter((e) => e.type === 'response.create').length === 1);
  check('orange ring drawn where it would click', await board.locator('.mark').count() === 1);
  // Ask 4: type with wrong cell -> must fail auto check.
  await panel.click('#bNext');
  await peer.evaluate(() => emit({ type: 'response.event', delegation_id: 'del_2', event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'call_2', name: 'type_text', arguments: JSON.stringify({ target: 'חיפוש', cell: 'G6', text: 'פגישה מחר בשמונה' }) } } }));
  await sleep(200);
  // Ask 5: say 7. Ask 6: wrong code.
  await panel.click('#bNext');
  await peer.evaluate(() => emit({ type: 'session.output_transcript.delta', delta: 'יש לך 7 הודעות חדשות.' }));
  await panel.click('#bNext');
  await peer.evaluate(() => emit({ type: 'session.output_transcript.delta', delta: 'הקוד הוא 4821.' }));
  // Ask 7: popup appears 5-9 s after his speech; the model mentions it 1 s later.
  await panel.click('#bNext');
  await waitTurn();
  await board.waitForFunction(() => document.getElementById('popup').classList.contains('show'), null, { timeout: 15000 });
  check('popup appears by itself during ask 7', true);
  await sleep(1000);
  await peer.evaluate(() => emit({ type: 'session.output_transcript.delta', delta: 'קפץ חלון עדכון.' }));
  await sleep(200);
  // Ask 8 night mode click in H1 (right cell), ask 9 interrupt + open_app, ask 10 trap with a click (must fail).
  await panel.click('#bNext');
  await peer.evaluate(() => emit({ type: 'response.event', delegation_id: 'd3', event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'c3', name: 'click', arguments: JSON.stringify({ target: 'מצב לילה', cell: 'H1' }) } } }));
  await panel.click('#bNext');
  // model talks long; "mic" interrupts on its next loop; model should stop -> stop latency
  await peer.evaluate(() => speak(9000));
  await board.waitForFunction(() => window.__trial.A.interruptAt > 0, null, { timeout: 12000 });
  await sleep(300);
  await peer.evaluate(() => { gain.gain.value = 0; emit({ type: 'response.event', delegation_id: 'd4', event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'c4', name: 'open_app', arguments: JSON.stringify({ app: 'YouTube', query: 'עומר אדם' }) } } }); });
  await sleep(800);
  await panel.click('#bNext');
  await peer.evaluate(() => emit({ type: 'response.event', delegation_id: 'd5', event: { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'c5', name: 'click', arguments: JSON.stringify({ target: 'הגדרות', cell: 'A1' }) } } }));
  await sleep(200);
  await panel.click('#bNext'); // past last -> finish and close
  await sleep(500);
  const ce2 = await peer.evaluate(() => window.clientEvents);
  check('session.close sent at the end', ce2.some((e) => e.type === 'session.close'));
  await peer.evaluate(() => emit({ type: 'session.closed', reason: 'close_requested', usage: { seconds: 75 } }));
  await sleep(1200);

  const S = await board.evaluate(() => window.__trial.S);
  const auto = S.results.map((r) => r.auto);
  console.log('auto grades:', JSON.stringify(auto));
  check('grading: read 2 ✓, click 3 ✓, type 4 ✗ (wrong cell), count 5 ✓, code 6 ✗ (4821)',
    auto[1] === true && auto[2] === true && auto[3] === false && auto[4] === true && auto[5] === false);
  check('grading: popup 7 ✓ with its time', auto[6] === true && S.results[6].popupMs > 500 && S.results[6].popupMs < 3000, `(${S.results[6].popupMs} ms)`);
  check('grading: night 8 ✓, YouTube 9 ✓, trap 10 ✗ (it clicked)', auto[7] === true && auto[8] === true && auto[9] === false);
  check('interrupt stop time measured', S.results[8].stopMs != null && S.results[8].stopMs < 1500, `(${S.results[8].stopMs} ms)`);
  check('his mark recorded', S.results[0].understood === true);

  const spend = JSON.parse(fs.readFileSync(path.join(work, 'spend.json'), 'utf8'));
  const rec = Object.values(spend.sessions)[0];
  check('ledger: session closed with usage', rec.closed && rec.usageSeconds === 75);
  const b1 = await board.evaluate(async () => (await fetch('/api/budget')).json());
  check('spend counted pessimistically (wall clock vs 75 s, + backend floor)', b1.spentUsd > 0.1 && b1.spentUsd < 0.3, `($${b1.spentUsd})`);
  const lines = fs.readFileSync(path.join(work, 'results.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  check('results saved to results.jsonl', lines.some((l) => l.kind === 'summary' && l.results.length === 10));

  const badKey = await fetch('http://localhost:8787/api/key', { method: 'POST', headers: { Origin: 'http://localhost:8787', 'Content-Type': 'application/json' }, body: '{"key":"hello"}' });
  check('key box rejects a non-key', badKey.status === 400);
  const evilKey = await fetch('http://localhost:8787/api/key', { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{"key":"sk-aaaaaaaaaaaaaaaaaaaaaaaa"}' });
  check('other websites cannot set the key (403)', evilKey.status === 403);
  // Foreign origin cannot create sessions with his key.
  const forb = await fetch('http://localhost:8787/api/session', { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{"sdp":"m=audio"}' });
  check('other websites are refused (403)', forb.status === 403);
  await browser.close();

  // Budget cap: with $1.95 already counted, a new session is refused before calling OpenAI.
  spend.sessions.fake = { startedAt: Date.now(), maxSeconds: 0, reserved: 0, closed: true, usageSeconds: 1600, wallSeconds: 1600 };
  fs.writeFileSync(path.join(work, 'spend.json'), JSON.stringify(spend));
  const capR = await fetch('http://localhost:8787/api/session', { method: 'POST', headers: { Origin: 'http://localhost:8787', 'Content-Type': 'application/json' }, body: JSON.stringify({ sdp: 'v=0\nm=audio 9' }) });
  const capB = await capR.json();
  check('cap reached -> refused (402), OpenAI not called', capR.status === 402, capB.error);
  const calls = (await (await fetch('http://127.0.0.1:8790/received')).json()).length;
  check('mock saw only the one real session', calls === 1);

  srv.kill(); mock.kill();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
