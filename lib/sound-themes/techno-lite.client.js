// Sound theme "Techno Lite": the same synth voices as Techno (kick, hat, saw stab, triangle lead) but with no
// background timer and no queue. Each event schedules its own few hits on the Web Audio clock, 128 BPM spacing.
// Mute and volume go through the shell's master gain; the shell also calls setSilent() on the same click, so
// every hit already handed to the audio clock is stopped and the theme's bus is cut at once.
const TLT_STEP = 60 / 128 / 4;
let tltIn = null, tltSrcs = [], tltSilent = false;
// Every voice started on the audio clock is remembered with its stop time, so a cut can stop it before it sounds.
function tltKeep(n, end) {
  const s = { n, end };
  tltSrcs.push(s);
  try { n.onended = () => { const i = tltSrcs.indexOf(s); if (i >= 0) tltSrcs.splice(i, 1); }; } catch {}
}
function tltStopSources(now) {
  tltSrcs.forEach(s => { try { s.n.stop(now); } catch {} });
  tltSrcs = [];
}
function tltKick(t, peak) {
  const c = sndCtx, o = c.createOscillator(), g = c.createGain();
  o.type = 'sine'; o.frequency.setValueAtTime(150, t); o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
  o.connect(g); g.connect(tltIn); o.start(t); o.stop(t + 0.32); tltKeep(o, t + 0.32);
}
function tltHat(t, peak) {
  const c = sndCtx;
  if (typeof c.createBufferSource !== 'function' || typeof c.createBiquadFilter !== 'function') return;
  // One noise buffer per theme, made once, like Techno's hat.
  if (!tltNoise) { tltNoise = c.createBuffer(1, Math.floor(c.sampleRate * 0.05), c.sampleRate); const nd = tltNoise.getChannelData(0); for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1; }
  const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
  s.buffer = tltNoise; f.type = 'highpass'; f.frequency.value = 7000;
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + 0.002); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
  s.connect(f); f.connect(g); g.connect(tltIn); s.start(t); s.stop(t + 0.06); tltKeep(s, t + 0.06);
}
function tltStab(f, t, len, peak, sweepTo) {
  const c = sndCtx, end = t + len;
  let dest = tltIn;
  if (typeof c.createBiquadFilter === 'function') {
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass'; lp.Q.value = 1.2; lp.frequency.setValueAtTime(1400, t); lp.frequency.exponentialRampToValueAtTime(sweepTo || 800, end);
    lp.connect(tltIn); dest = lp;
  }
  const o = c.createOscillator(), g = c.createGain();
  o.type = 'sawtooth'; o.frequency.setValueAtTime(f, t);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, end);
  o.connect(g); g.connect(dest); o.start(t); o.stop(end + 0.05); tltKeep(o, end + 0.05);
}
const TLT_PITCH = { claude: 110, codex: 220, omp: 165, gemini: 330 };
// Each event: a list of hits at 16th-note offsets from now.
function tltPlay(core, hits) {
  if (!tltIn || !sndCtx || tltSilent) return;
  const t0 = sndCtx.currentTime + 0.01;
  hits.forEach(h => {
    const t = t0 + h.at * TLT_STEP;
    if (h.kick) tltKick(t, h.kick);
    if (h.hat) tltHat(t, h.hat);
    if (h.hz) tltStab(h.hz, t, h.len || 0.12, h.peak || 0.08, h.sweep);
  });
  sndPulse(core);
}
// Silent or leaving: stop every hit already scheduled (some are up to a second ahead) and cut the bus at once.
function tltCut() {
  const c = sndCtx;
  if (!c) return;
  tltStopSources(c.currentTime);
  if (tltIn) {
    const g = tltIn.gain;
    try { if (g.cancelScheduledValues) g.cancelScheduledValues(c.currentTime); g.setTargetAtTime(0, c.currentTime, 0.005); } catch { try { g.value = 0; } catch {} }
  }
}
let tltNoise = null;
sndRegister({
  id: 'techno-lite', name: 'Techno Lite', order: 3, mergesActivity: true,
  start() {
    if (!sndCtx || !sndOut) return;
    tltIn = sndCtx.createGain(); tltIn.gain.value = 0.9;
    const comp = sndCtx.createDynamicsCompressor();
    comp.threshold.value = -18; comp.ratio.value = 6;
    tltIn.connect(comp); comp.connect(sndOut);
    tltSrcs = []; tltSilent = false;
  },
  stop() {
    if (sndCtx) tltStopSources(sndCtx.currentTime); else tltSrcs = [];
    if (tltIn) { try { tltIn.disconnect(); } catch {} }
    tltIn = null; tltSilent = false;
  },
  // Shell hook: mute, volume 0, a suspended context or a theme switch. Hits are stopped now, not left to play.
  setSilent(silent) {
    tltSilent = silent;
    if (silent) tltCut();
    else if (tltIn) {
      const g = tltIn.gain;
      try { if (g.cancelScheduledValues) g.cancelScheduledValues(sndCtx.currentTime); g.setValueAtTime(0.9, sndCtx.currentTime); } catch { try { g.value = 0.9; } catch {} }
    }
  },
  onActivity(core, vel) { const b = TLT_PITCH[core] || 220, v = Math.min(1, vel || 1); tltPlay(core, [{ hat: 0.06 * v }, { hz: b, len: 0.1, peak: 0.07 * v }]); },
  onDone(core) { const b = TLT_PITCH[core] || 220; tltPlay(core, [0, 2, 4, 6].map((s, i) => ({ at: s, hz: b * [1, 1.25, 1.5, 2][i], len: 0.14, peak: 0.07 })).concat([{ at: 0, kick: 0.6 }, { at: 4, kick: 0.6 }])); },
  onNeedsInput(core) { const b = TLT_PITCH[core] || 220; tltPlay(core, [{ at: 0, hz: b * 2, len: 0.2, peak: 0.08, sweep: 2000 }, { at: 4, hz: b * 3, len: 0.25, peak: 0.08, sweep: 2000 }]); },
  onError(core) { const b = TLT_PITCH[core] || 220; tltPlay(core, [{ at: 0, kick: 0.9 }, { at: 0, hz: b, len: 0.3, peak: 0.09, sweep: 300 }]); },
  onAlert(core) { tltPlay(core || 'claude', [{ at: 0, hz: 440, len: 0.4, peak: 0.07, sweep: 1600 }, { at: 4, hz: 660, len: 0.4, peak: 0.07, sweep: 1600 }, { at: 0, kick: 0.7 }, { at: 4, kick: 0.7 }]); },
  onNewSession(core) { const hits = [0, 1, 2, 3, 4, 5, 6, 7].map((s, i) => ({ at: s / 2, hat: 0.02 + i * 0.01 })); hits.push({ at: 8, kick: 0.6 }); tltPlay(core, hits); }
});
