const { test } = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const client = require('../lib/sound-client');

// Fake DOM + Web Audio with a hand-driven clock and timer list. Every source records its scheduled start,
// every stop() call it received, and the gain nodes are visible, so the tests can prove when a note was
// handed to the clock and whether a mute/theme switch stopped it before it could sound.
function rig(stored) {
  const store = stored ? { 'command-mesh-sound': JSON.stringify(stored) } : {};
  const els = {};
  const mk = id => (els[id] = { id, value: '40', textContent: '', hidden: false, dataset: {}, classList: { toggle() {} }, setAttribute() {}, addEventListener() {} });
  ['#snd-toggle', '#snd-vol', '#snd-pct', '#snd-hint', '#snd-menu-btn'].forEach(mk);
  mk('#snd-menu').innerHTML = '';
  const oscs = [], bufs = [], gains = [];
  const param = () => ({
    value: 0, f0: undefined,
    setValueAtTime(v) { if (this.f0 === undefined) this.f0 = v; this.value = v; },
    linearRampToValueAtTime(v) { this.value = v; },
    exponentialRampToValueAtTime(v) { this.value = v; },
    setTargetAtTime(v) { this.value = v; },
    cancelScheduledValues() {},
  });
  const node = () => ({ connect(to) { this.to = to; }, disconnect() { this.gone = true; },
    gain: param(), frequency: param(), detune: param(), Q: param(), threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() });
  let cost = 0; // seconds of audio-clock time one node creation costs (0 = instant)
  class AC {
    constructor() { this.currentTime = 0; this.state = 'running'; this.sampleRate = 8000; this.destination = {}; }
    createGain() { const g = node(); this.currentTime += cost; gains.push(g); return g; }
    createDynamicsCompressor() { this.currentTime += cost; return node(); }
    createBiquadFilter() { this.currentTime += cost; return node(); }
    createBuffer(ch) { return { channels: ch, getChannelData: () => new Float32Array(8) }; }
    createBufferSource() { const self = this, n = node(); self.currentTime += cost; n.stops = []; n.start = t => { n.t = t; n.at = self.currentTime; }; n.stop = t => { n.stops.push(t); n.end = t; }; bufs.push(n); return n; }
    createOscillator() { const self = this, n = node(); self.currentTime += cost; n.stops = []; n.type = 'sine'; n.start = t => { n.t = t; n.at = self.currentTime; }; n.stop = t => { n.stops.push(t); n.end = t; }; oscs.push(n); return n; }
    resume() { this.state = 'running'; }
  }
  const timers = new Map(); let seq = 0;
  const ctx = {
    console, Math, Number, String, JSON, Array, Object, Float32Array, Date,
    setTimeout: () => 0,
    setInterval: f => { const id = ++seq; timers.set(id, f); return id; },
    clearInterval: id => { timers.delete(id); },
    AudioContext: AC,
    localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
    document: { querySelector: s => els[s] || null, querySelectorAll: () => [], addEventListener() {} },
  };
  vm.createContext(ctx);
  vm.runInContext(client.source, ctx);
  const run = code => vm.runInContext(code, ctx);
  const at = ms => { ctx.__ms = ms; run('sndCtx.currentTime = ' + ms / 1000); };
  const tick = () => { for (const f of [...timers.values()]) f(); };
  return { run, at, tick, oscs, bufs, gains, timers, els, ctx, setCost: ms => { cost = ms / 1000; } };
}

const STEP = 60 / 128 / 4;
const SPEED = ms => ms / 1000;
const stepsOf = (srcs, t0) => srcs.map(s => Math.round((s.t - t0) / STEP));
const onGrid = (srcs, t0) => srcs.every(s => Math.abs((s.t - t0) / STEP - Math.round((s.t - t0) / STEP)) < 1e-6);
const stoppedBefore = (srcs, when) => srcs.every(s => s.stops.some(t => t <= when + 1e-9));

test('techno: steady ticks schedule the pattern exactly on the 16th grid, once per step', () => {
  const r = rig();
  r.run('sndUnlock()');
  const t0 = r.run('tecT0');
  for (let ms = 0; ms <= 1200; ms += 25) { r.at(ms); r.tick(); }
  const end = SPEED(1200) + 0.12; // last horizon
  const expected = [];
  for (let s = 0; t0 + s * STEP < end; s++) expected.push(s);
  assert.ok(expected.length >= 10);
  const kicks = r.oscs.filter(o => o.type === 'sine' && o.frequency.f0 === 150);
  const leads = r.oscs.filter(o => o.type === 'triangle');
  assert.deepStrictEqual(stepsOf(kicks, t0), expected.filter(s => s % 4 === 0));
  assert.deepStrictEqual(stepsOf(r.bufs, t0), expected.filter(s => s % 4 === 2));
  assert.deepStrictEqual(stepsOf(leads, t0), expected.filter(s => r.run('TEC_MELODY[' + (s % 32) + ']') !== null));
  for (const o of leads) assert.strictEqual(o.frequency.f0, r.run('TEC_MELODY[' + (Math.round((o.t - t0) / STEP) % 32) + ']'));
  assert.ok(onGrid([...r.oscs, ...r.bufs], t0), 'every start is on the grid');
  assert.strictEqual(r.run('tecQueue.length'), 0);
  assert.strictEqual(r.run('tecPending.length'), 0);
});

test('techno: a late scheduler callback skips the missed steps instead of playing them late', () => {
  const r = rig();
  r.run('sndUnlock()');
  const t0 = r.run('tecT0');
  r.at(0); r.tick();
  for (let ms = 25; ms <= 200; ms += 25) { r.at(ms); r.tick(); }
  r.run("SND_THEMES.techno.onDone('claude')");
  const qStep = r.run('tecQueue.length && tecQueue[0].step');
  const beforeOsc = r.oscs.length, beforeBuf = r.bufs.length;
  const now = SPEED(790), margin = r.run('TEC_MARGIN');
  // The tab was busy: currentTime jumped 590 ms past the timer, far beyond the 120 ms lookahead.
  r.at(790); r.tick();
  const newOsc = r.oscs.slice(beforeOsc), newBuf = r.bufs.slice(beforeBuf);
  const first = Math.ceil((now + margin - t0) / STEP - 1e-9), horizon = now + 0.12;
  assert.ok(qStep < first, 'the queued event really was for a missed step');
  assert.ok(newOsc.length + newBuf.length > 0);
  assert.ok(newOsc.every(o => o.t >= now - 1e-9), 'no note is scheduled in the past');
  assert.ok(onGrid([...newOsc, ...newBuf], t0), 'the catch-up stays on the grid');
  // Only the steps still in the window played: the missed pattern and the missed event are gone.
  let expectedNotes = 0;
  for (let s = first; t0 + s * STEP < horizon; s++) {
    expectedNotes += (s % 4 === 0 ? 1 : 0) + (s % 4 === 2 ? 1 : 0);
    if (r.run('TEC_MELODY[' + (s % 32) + ']') !== null) expectedNotes++;
  }
  assert.strictEqual(newOsc.length + newBuf.length, expectedNotes);
  assert.strictEqual(r.run('tecQueue.length'), 0, 'the missed event is dropped, not replayed late');
  assert.strictEqual(r.run('tecPending.length'), 0);
  assert.strictEqual(r.run('tecHushed'), false);
});

test('techno: a callback that lands just past a grid step starts nothing before the clock', () => {
  const r = rig();
  r.run('sndUnlock()');
  const t0 = r.run('tecT0');
  // Irregular intervals: several land 1-4 ms after a step boundary (103, 220.2, 571.8 ms).
  const times = [0, 25, 61, 103, 140, 178, 200, 220.2, 250, 300, 355, 400, 470, 520, 571.8, 600, 666, 700, 760, 800, 850, 900, 950, 1000, 1050, 1100, 1150, 1200];
  let total = 0;
  for (const ms of times) {
    const before = SPEED(ms), oscN = r.oscs.length, bufN = r.bufs.length;
    r.at(ms); r.tick();
    const fresh = [...r.oscs.slice(oscN), ...r.bufs.slice(bufN)];
    total += fresh.length;
    assert.ok(fresh.every(s => s.t >= before - 1e-9), 'no note starts before the tick that scheduled it (' + ms + ' ms)');
    assert.ok(fresh.every(s => s.t >= s.at - 1e-9), 'no note is handed a start time the clock has passed (' + ms + ' ms)');
    assert.ok(onGrid(fresh, t0), 'every note stays on the grid (' + ms + ' ms)');
  }
  assert.ok(total > 10);
  assert.strictEqual(r.run('tecT0'), t0, 'the grid origin never moves');
});

test('techno: a suspension the scheduler sees first still wakes when the context resumes', () => {
  const r = rig();
  r.run('sndUnlock()');
  r.at(100); r.tick();
  // The scheduler tick notices the suspended context before any statechange handler has run.
  r.run("sndCtx.state = 'suspended'");
  r.at(125); r.tick();
  assert.strictEqual(r.run('tecTimer'), null);
  assert.strictEqual(r.run('sndSilent'), true, 'the shell knows it is silent');
  // Both handlers now observe a running context: the first must still wake the theme.
  r.run("sndCtx.state = 'running'; sndCtx.onstatechange(); sndCtx.onstatechange()");
  assert.strictEqual(r.run('tecHushed'), false);
  assert.notStrictEqual(r.run('tecTimer'), null);
  assert.strictEqual(r.timers.size, 1, 'exactly one scheduler');
});

test('techno: a step too close to build before its grid time is skipped, not started late', () => {
  const r = rig();
  r.run('sndUnlock()');
  r.at(0); r.tick();
  const t0 = r.run('tecT0');
  const oscN = r.oscs.length, bufN = r.bufs.length;
  // Step 4 (kick + lead) is 1.2 ms away: closer than the scheduling margin, so it must be skipped.
  r.at((t0 + 4 * STEP) * 1000 - 1.2); r.tick();
  const started = [...r.oscs.slice(oscN), ...r.bufs.slice(bufN)].filter(s => s.t !== undefined);
  assert.deepStrictEqual(started, []);
  assert.ok(!stepsOf(r.oscs.slice(oscN), t0).includes(4));
});

test('techno: a voice is not started at a grid time the clock has already passed', () => {
  const r = rig();
  r.run('sndUnlock()');
  r.at(0); r.tick();
  r.setCost(6); // each node creation costs 6 ms: the step crosses its boundary while it is built
  const t0 = r.run('tecT0');
  const oscN = r.oscs.length, bufN = r.bufs.length;
  r.at((t0 + 4 * STEP) * 1000 - 10); r.tick(); // 10 ms ahead: inside the window and past the margin
  const made = [...r.oscs.slice(oscN), ...r.bufs.slice(bufN)];
  assert.ok(made.length > 0, 'the step was attempted');
  assert.ok(made.every(s => s.t === undefined), 'nothing was started after its grid time passed');
});

test('techno: muting between ticks drops the queue and stops every scheduled source at once', () => {
  const r = rig();
  r.run('sndUnlock()');
  for (let ms = 0; ms <= 300; ms += 25) { r.at(ms); r.tick(); }
  // A short event and a long session motif: both leave notes queued for steps ahead.
  r.run("SND_THEMES.techno.onDone('omp')");
  r.run("SND_THEMES.techno.onNewSession('omp')");
  r.at(300); r.tick();
  assert.ok(r.run('tecQueue.length + tecPending.length') > 0, 'notes are waiting');
  const open = [...r.oscs, ...r.bufs];
  assert.ok(open.length > 0);
  const cutAt = SPEED(300);
  r.run('sndSet({ muted: true })'); // the click itself, no scheduler tick in between
  assert.strictEqual(r.run('tecTimer'), null, 'timer cleared');
  assert.strictEqual(r.run('tecQueue.length'), 0, 'queued notes dropped');
  assert.strictEqual(r.run('tecPending.length'), 0, 'pending notes dropped');
  assert.strictEqual(r.run('tecSrcs.length'), 0, 'source handles released');
  assert.strictEqual(r.run('tecHushed'), true);
  assert.ok(Math.abs(r.run('tecIn.gain.value')) < 1e-9, 'theme bus ramped to 0');
  assert.ok(stoppedBefore(open, cutAt), 'every scheduled source was stopped by the mute');
  const total = r.oscs.length + r.bufs.length;
  r.at(325); r.tick(); // no timer left: nothing new
  assert.strictEqual(r.oscs.length + r.bufs.length, total);
  // Unmuting wakes the grid at once; volume 0 is the same cut.
  const before = r.oscs.length + r.bufs.length;
  r.run('sndSet({ muted: false })');
  assert.notStrictEqual(r.run('tecTimer'), null, 'timer back');
  const fresh = [...r.oscs, ...r.bufs].slice(before);
  assert.ok(fresh.length > 0, 'the grid resumes at once');
  assert.ok(fresh.every(o => o.t >= cutAt - 1e-9), 'nothing replayed from before the mute');
  assert.ok(onGrid(fresh, r.run('tecT0')), 'still on the same grid phase');
  r.run('sndSet({ volume: 0 })');
  assert.strictEqual(r.run('tecTimer'), null, 'volume 0 cuts too');
  r.run('sndSet({ volume: 33 })');
  assert.notStrictEqual(r.run('tecTimer'), null, 'timer back');
});

test('techno: suspending the context cuts at once, resuming wakes it again', () => {
  const r = rig();
  r.run('sndUnlock()');
  for (let ms = 0; ms <= 300; ms += 25) { r.at(ms); r.tick(); }
  const open = [...r.oscs, ...r.bufs];
  assert.ok(open.length > 0);
  const cutAt = SPEED(300);
  r.run("sndCtx.state = 'suspended'; sndCtx.onstatechange()");
  assert.strictEqual(r.run('tecTimer'), null);
  assert.strictEqual(r.run('tecSrcs.length'), 0);
  assert.ok(stoppedBefore(open, cutAt));
  r.run("sndCtx.state = 'running'; sndCtx.onstatechange()");
  assert.notStrictEqual(r.run('tecTimer'), null);
});

test('techno: a theme switch clears the timer, the queues and every scheduled source', () => {
  const r = rig();
  r.run('sndUnlock()');
  for (let ms = 0; ms <= 300; ms += 25) { r.at(ms); r.tick(); }
  r.run("SND_THEMES.techno.onNewSession('codex')");
  r.at(300); r.tick();
  const out = r.run('sndOut');
  const open = [...r.oscs, ...r.bufs];
  assert.ok(open.length > 0);
  const cutAt = SPEED(300);
  r.run("sndSetTheme('classic')");
  assert.strictEqual(r.run('sndActive.id'), 'classic');
  assert.strictEqual(r.run('tecTimer'), null);
  assert.strictEqual(r.run('tecQueue.length'), 0);
  assert.strictEqual(r.run('tecPending.length'), 0);
  assert.strictEqual(r.run('tecIn'), null);
  assert.strictEqual(r.run('tecSrcs.length'), 0);
  assert.ok(stoppedBefore(open, cutAt));
  assert.strictEqual(out.gain.value, 0, 'old theme output silenced');
  assert.strictEqual(r.timers.size, 0, 'no scheduler left running');
  const n = r.oscs.length + r.bufs.length;
  r.run('tecSchedule()');
  assert.strictEqual(r.oscs.length + r.bufs.length, n, 'a stray tick schedules nothing');
});

test('techno lite: mute cuts every hit it scheduled ahead at once, nothing is left queued', () => {
  const r = rig({ theme: 'techno-lite' });
  r.run('sndUnlock()');
  assert.strictEqual(r.run('sndActive.id'), 'techno-lite');
  r.run("SND_THEMES['techno-lite'].onDone('codex')");
  const oscs = r.oscs.length, bufs = r.bufs.length;
  assert.ok(oscs >= 6 && bufs === 0, 'four stabs and two kicks, no timer and no queue');
  assert.ok(r.oscs.every(o => o.t >= 0.01 - 1e-9), 'hits are scheduled ahead on the clock');
  const open = [...r.oscs, ...r.bufs];
  const cutAt = r.run('sndCtx.currentTime');
  r.run('sndSet({ muted: true })');
  assert.strictEqual(r.run('tltSilent'), true);
  assert.strictEqual(r.run('tltSrcs.length'), 0);
  assert.ok(Math.abs(r.run('tltIn.gain.value')) < 1e-9, 'theme bus cut to 0');
  assert.ok(stoppedBefore(open, cutAt), 'every scheduled hit was stopped');
  assert.strictEqual(r.timers.size, 0, 'Techno Lite never needs a timer');
  // Nothing can slip in while silent, and sound comes back after unmute.
  const quiet = r.oscs.length + r.bufs.length;
  r.run("SND_THEMES['techno-lite'].onDone('omp')");
  assert.strictEqual(r.oscs.length + r.bufs.length, quiet);
  r.run('sndSet({ muted: false })');
  assert.strictEqual(r.run('tltIn.gain.value'), 0.9);
  r.run("SND_THEMES['techno-lite'].onActivity('claude', 1)");
  assert.strictEqual(r.oscs.length + r.bufs.length, quiet + 2, 'hat + stab again');
  // A switch stops the hits that are still ahead as well.
  r.run("SND_THEMES['techno-lite'].onDone('omp')");
  const pending = [...r.oscs, ...r.bufs];
  const switchedAt = r.run('sndCtx.currentTime');
  r.run("sndSetTheme('classic')");
  assert.strictEqual(r.run('tltIn'), null);
  assert.strictEqual(r.run('tltSrcs.length'), 0);
  assert.ok(stoppedBefore(pending, switchedAt));
});

test('both techno themes take a poll that lands before the resume handler', () => {
  for (const theme of ['techno', 'techno-lite']) {
    const r = rig({ theme });
    r.run('sndUnlock()');
    r.at(500);
    r.run("sndCtx.state = 'suspended'; sndCtx.onstatechange()");
    r.ctx.__st = { entries: [], sessions: [{ key: 's1', provider: 'claude', running: true }] };
    r.run('soundTick(__st)'); // the poll memory is primed while suspended
    r.at(555);
    r.run("sndCtx.state = 'running'"); // resumed, but the queued statechange has not run yet
    r.ctx.__st = { entries: [], sessions: [{ key: 's1', provider: 'claude', running: false }] };
    r.run('soundTick(__st)');
    if (theme === 'techno') {
      assert.notStrictEqual(r.run('tecTimer'), null, theme + ': scheduler resumed before dispatch');
      assert.strictEqual(r.run('tecQueue.length'), 1, theme + ': done event accepted');
      // The first scheduler callback after that poll must still sound the chime on its step.
      r.at(580); r.tick();
      assert.strictEqual(r.oscs.filter(o => o.type === 'sawtooth').length, 1, theme + ': first chime note scheduled');
      assert.strictEqual(r.run('tecQueue.length'), 0);
      assert.ok(r.run('tecPending.length') > 0, theme + ': the rest of the motif is still queued');
    } else {
      assert.ok(r.oscs.length >= 6, theme + ': done chime scheduled');
    }
    const played = r.oscs.length + r.bufs.length;
    r.run('sndCtx.onstatechange(); sndCtx.onstatechange()');
    assert.strictEqual(r.oscs.length + r.bufs.length, played, theme + ': nothing replayed');
    assert.strictEqual(r.timers.size, theme === 'techno' ? 1 : 0);
  }
});
