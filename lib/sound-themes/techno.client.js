// Sound theme "Techno": a steady 128 BPM grid with a quiet four-on-the-floor kick and offbeat hats that run
// while the theme is on. Each event is queued and starts on the next 16th-note step, so events land on the
// beat and never smear. Each agent keeps its own stab pitch (claude low, codex high, omp mid, gemini bright).
// Audio-clock lookahead (same shape as the Jazz theme): a 25 ms timer schedules every step in the next 120 ms
// at its exact grid time. A delayed callback skips the steps that already went by instead of starting their
// notes late. Mute, volume 0, a suspended context or a theme switch stop every scheduled source at once.
const TEC_BPM = 128, TEC_STEP = 60 / TEC_BPM / 4; // one 16th note
const TEC_AHEAD = 0.12; // lookahead window: steps this close are scheduled now, at their grid time
const TEC_GRID_EPS = 1e-9; // float slack only: far below one sample, so a step that has started is never reused
const TEC_MARGIN = 0.005; // a step closer than this is skipped: building its voices would cross its grid time
const TEC_PITCH = { claude: 110, codex: 220, omp: 165, gemini: 330 };
// Lead melody: a two-bar loop in A minor on the 16th grid (32 steps). null = rest. Plays under the events.
const TEC_MELODY = [
  440, null, 523, null, 659, null, 587, null, 523, null, null, null, 659, null, 784, null,
  784, null, 659, null, 587, null, 523, null, 440, null, null, null, 523, null, 659, null
];
let tecIn = null, tecComp = null, tecNoise = null, tecTimer = null, tecT0 = 0, tecNext = 0;
let tecQueue = [], tecPending = [], tecSeen = new Set(), tecSrcs = [], tecHushed = false;

// Every voice started on the audio clock is remembered with its stop time, so a cut can stop it before it
// sounds. Nodes that ended on their own are forgotten; the scheduler prunes the rest as a fallback.
function tecKeep(n, end) {
  const s = { n, end };
  tecSrcs.push(s);
  try { n.onended = () => { const i = tecSrcs.indexOf(s); if (i >= 0) tecSrcs.splice(i, 1); }; } catch {}
}
function tecStopSources(now) {
  tecSrcs.forEach(s => { try { s.n.stop(now); } catch {} });
  tecSrcs = [];
}
// Kick: sine that drops in pitch.
function tecKick(t, peak) {
  const c = sndCtx, o = c.createOscillator(), g = c.createGain();
  o.type = 'sine';
  o.frequency.setValueAtTime(150, t); o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
  o.connect(g); g.connect(tecIn);
  if (t < c.currentTime) return; // the clock crossed the grid while this voice was built
  o.start(t); o.stop(t + 0.32); tecKeep(o, t + 0.32);
}
// Hat: short high-passed noise burst (noise buffer made once, reused).
function tecHat(t, peak) {
  const c = sndCtx;
  if (typeof c.createBufferSource !== 'function' || typeof c.createBiquadFilter !== 'function') return;
  if (!tecNoise) { tecNoise = c.createBuffer(1, Math.floor(c.sampleRate * 0.1), c.sampleRate); const d = tecNoise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
  const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
  s.buffer = tecNoise; f.type = 'highpass'; f.frequency.value = 7000;
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + 0.002); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
  s.connect(f); f.connect(g); g.connect(tecIn);
  if (t < c.currentTime) return;
  s.start(t); s.stop(t + 0.06); tecKeep(s, t + 0.06);
}
// Stab: one saw through a gentle low-pass (low resonance, so it does not ring or hiss).
function tecStab(f, t, len, peak, sweepTo) {
  const c = sndCtx, end = t + len;
  let dest = tecIn;
  if (typeof c.createBiquadFilter === 'function') {
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass'; lp.Q.value = 1.2;
    lp.frequency.setValueAtTime(1400, t);
    lp.frequency.exponentialRampToValueAtTime(sweepTo || 800, end);
    lp.connect(tecIn); dest = lp;
  }
  const o = c.createOscillator(), g = c.createGain();
  o.type = 'sawtooth'; o.frequency.setValueAtTime(f, t);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, end);
  o.connect(g); g.connect(dest);
  if (t < c.currentTime) return;
  o.start(t); o.stop(end + 0.05); tecKeep(o, end + 0.05);
}
// Time of a 16th-note step (absolute audio time).
function tecStepTime(step) { return tecT0 + step * TEC_STEP; }
// Steady pattern: kick on every beat (quiet), hat on the offbeats. Runs only while the theme is on.
function tecPattern(step, when) {
  if (step % 4 === 0) tecKick(when, 0.35);
  if (step % 4 === 2) tecHat(when, 0.03);
  const hz = TEC_MELODY[step % TEC_MELODY.length];
  if (hz) tecLead(hz, when);
}
// Lead: a soft triangle through a low-pass, a little under the kick and bass so the melody sits on top.
function tecLead(hz, t) {
  const c = sndCtx, len = TEC_STEP * 1.8, end = t + len;
  const o = c.createOscillator(), g = c.createGain();
  let dest = tecIn;
  if (typeof c.createBiquadFilter === 'function') {
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass'; lp.Q.value = 0.7; lp.frequency.value = 3000;
    lp.connect(tecIn); dest = lp;
  }
  o.type = 'triangle'; o.frequency.setValueAtTime(hz, t);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.05, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, end);
  o.connect(g); g.connect(dest);
  if (t < c.currentTime) return;
  o.start(t); o.stop(end + 0.05); tecKeep(o, end + 0.05);
}
// Render one queued event. Notes for later steps wait in tecPending and start only when their step enters the lookahead window,
// so muting or suspending stops them too.
function tecLater(s, fn) { tecPending.push({ s, fn }); }
function tecRender(ev, step) {
  const base = TEC_PITCH[ev.core] || 220;
  const plan = {
    activity: { notes: [{ at: 0, hz: base, len: 0.1, peak: 0.07 }], hats: [0] },
    done: { notes: [0, 2, 4, 6].map((s, i) => ({ at: s, hz: base * [1, 1.25, 1.5, 2][i], len: 0.14, peak: 0.07 })), kicks: [0, 4] },
    input: { notes: [{ at: 0, hz: base * 2, len: 0.2, peak: 0.08, sweep: 2000 }, { at: 4, hz: base * 3, len: 0.25, peak: 0.08, sweep: 2000 }] },
    error: { notes: [{ at: 0, hz: base, len: 0.3, peak: 0.09, sweep: 300 }], kicks: [0] },
    alert: { notes: [{ at: 0, hz: 440, len: 0.4, peak: 0.07, sweep: 1600 }, { at: 4, hz: 660, len: 0.4, peak: 0.07, sweep: 1600 }], kicks: [0, 4] },
    session: { hats: [0, 1, 2, 3, 4, 5, 6, 7], kicks: [8] }
  }[ev.type];
  if (!plan) return;
  (plan.notes || []).forEach(n => tecLater(step + n.at, w => tecStab(n.hz, w, n.len, n.peak, n.sweep)));
  (plan.kicks || []).forEach(k => tecLater(step + k, w => tecKick(w, 0.6)));
  (plan.hats || []).forEach((h, i) => tecLater(step + h, w => tecHat(w, ev.type === 'session' ? 0.02 + i * 0.01 : 0.06)));
}
// Silent or leaving: drop every queued note, stop every source already handed to the audio clock and fade
// the theme's own bus to 0 at once, then stop the timer. The grid origin (tecT0) is kept, so the pattern
// and the melody resume on the same 16th-note phase.
function tecHush() {
  const c = sndCtx;
  if (tecHushed || !c) return;
  tecHushed = true;
  clearInterval(tecTimer); tecTimer = null;
  tecQueue = []; tecPending = []; tecSeen = new Set();
  tecStopSources(c.currentTime);
  if (tecIn) {
    const g = tecIn.gain;
    try { if (g.cancelScheduledValues) g.cancelScheduledValues(c.currentTime); g.setTargetAtTime(0, c.currentTime, 0.005); } catch { try { g.value = 0; } catch {} }
  }
}
// Sound is back: reopen the bus, re-anchor on the first step that has not gone by, restart the timer and
// fill the lookahead now, so an event that arrives before the first tick still finds a step of its own.
function tecWake() {
  const c = sndCtx;
  if (!tecHushed || !c || !tecIn) return;
  tecHushed = false;
  const g = tecIn.gain;
  try { if (g.cancelScheduledValues) g.cancelScheduledValues(c.currentTime); g.setValueAtTime(0.9, c.currentTime); } catch { try { g.value = 0.9; } catch {} }
  tecNext = Math.max(0, Math.ceil((c.currentTime - tecT0) / TEC_STEP - TEC_GRID_EPS));
  tecTimer = setInterval(tecSchedule, 25);
  tecSchedule();
}
// Scheduler: every 25 ms, schedule each step in the next 120 ms at its exact grid time: the pattern, then
// queued events and their pending notes. A step whose time has already gone by is skipped, never played late.
function tecSchedule() {
  const c = sndCtx;
  if (!c || tecTimer === null || !tecIn) return;
  if (tecSrcs.length) tecSrcs = tecSrcs.filter(s => s.end > c.currentTime);
  // Muted, silent or suspended: tell the shell first, so its cached silence matches and a resume wakes us;
  // then stop everything at once and drop what was queued.
  if (!(c.state === 'running' && !snd.muted && snd.volume > 0)) { sndApplySilent(); tecHush(); return; }
  const horizon = c.currentTime + TEC_AHEAD;
  // Only steps far enough ahead to be built in time. A callback that runs late skips the missed steps
  // instead of cramming them in, and one that starts a hair before a boundary cannot hand Web Audio a
  // start time that has already passed while it wires up the voices.
  const first = Math.max(0, Math.ceil((c.currentTime + TEC_MARGIN - tecT0) / TEC_STEP - TEC_GRID_EPS));
  if (tecNext < first) {
    tecNext = first;
    tecQueue = tecQueue.filter(e => e.step >= first);
    tecPending = tecPending.filter(p => p.s >= first);
  }
  while (tecStepTime(tecNext) < horizon) {
    const step = tecNext++, when = tecStepTime(step);
    if (when < c.currentTime) { // the boundary crossed while this callback was building: skip, never late
      if (tecQueue.length) tecQueue = tecQueue.filter(e => e.step !== step);
      if (tecPending.length) tecPending = tecPending.filter(p => p.s !== step);
      continue;
    }
    tecPattern(step, when);
    if (tecQueue.length) {
      const due = tecQueue.filter(e => e.step === step);
      if (due.length) { tecQueue = tecQueue.filter(e => e.step !== step); due.forEach(e => tecRender(e, step)); }
    }
    if (tecPending.length) {
      const due = tecPending.filter(p => p.s === step);
      if (due.length) { tecPending = tecPending.filter(p => p.s !== step); due.forEach(p => p.fn(when)); }
    }
  }
  tecSeen = new Set([...tecSeen].filter(k => Number(k.split('|')[0]) >= tecNext - 64));
}
// Queue an event on the next step that has not been scheduled yet. Activity is merged: one stab per agent per step.
function tecQueueEvent(type, core, vel) {
  if (tecTimer === null) return;
  // The first step that has not started yet, judged by the audio clock, so a fresh event is never placed in the past.
  const step = Math.max(tecNext, Math.ceil((sndCtx.currentTime + 0.01 - tecT0) / TEC_STEP));
  if (type === 'activity') {
    const key = step + '|' + core;
    if (tecSeen.has(key)) return;
    tecSeen.add(key);
  }
  tecQueue.push({ step, type, core, vel: vel || 1 });
  sndPulse(core);
}
sndRegister({
  id: 'techno', name: 'Techno', order: 2, mergesActivity: true,
  start() {
    const c = sndCtx;
    if (!c || !sndOut) return;
    tecIn = c.createGain();
    tecIn.gain.value = 0.9;
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -18; comp.knee.value = 10; comp.ratio.value = 6; comp.attack.value = 0.005; comp.release.value = 0.2;
    tecIn.connect(comp); comp.connect(sndOut); tecComp = comp;
    tecT0 = c.currentTime + 0.1; tecNext = 0;
    tecQueue = []; tecPending = []; tecSeen = new Set(); tecSrcs = []; tecHushed = false;
    tecTimer = setInterval(tecSchedule, 25);
  },
  stop() {
    clearInterval(tecTimer);
    tecTimer = null; tecQueue = []; tecPending = []; tecSeen = new Set();
    if (sndCtx) tecStopSources(sndCtx.currentTime); else tecSrcs = [];
    if (tecIn) { try { tecIn.disconnect(); } catch {} }
    tecIn = null; tecComp = null; tecHushed = false;
  },
  // Shell hook: mute, volume 0, a suspended context or a theme switch. Sound is cut now, not at the next tick.
  setSilent(silent) { if (silent) tecHush(); else tecWake(); },
  onActivity(core, vel) { tecQueueEvent('activity', core, Math.min(1, vel || 1)); },
  onDone(core) { tecQueueEvent('done', core); },
  onNeedsInput(core) { tecQueueEvent('input', core); },
  onError(core) { tecQueueEvent('error', core); },
  onAlert(core) { tecQueueEvent('alert', core || 'claude'); },
  onNewSession(core) { tecQueueEvent('session', core); }
});
