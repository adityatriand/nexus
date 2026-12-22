// Synthesizes the Nexus sounds into src-tauri/sounds/*.wav (mono, 44.1 kHz, 16-bit). Run: node scripts/make-sounds.mjs
// Generated, not sampled: no licensing, and the timings follow the splash animation in src/index.css.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const SR = 44100;
const OUT = path.resolve(import.meta.dirname, "../src-tauri/sounds");

// FM bell: a sine carrier bent by a decaying modulator, so it starts bright and settles to a pure tone.
function bell(buf, t0, freq, { amp = 0.25, decay = 0.5, ratio = 2, index = 2 } = {}) {
  const start = Math.floor(t0 * SR);
  const end = Math.min(buf.length, start + Math.floor(decay * 6 * SR));
  for (let i = start; i < end; i++) {
    const t = (i - start) / SR;
    const env = Math.min(1, t / 0.004) * Math.exp(-t / decay);
    const mod = index * Math.exp(-t / (decay * 0.4)) * Math.sin(2 * Math.PI * freq * ratio * t);
    buf[i] += amp * env * Math.sin(2 * Math.PI * freq * t + mod);
  }
}

// Soft pad: slightly detuned sines with a slow attack, for the amber halo swell.
function pad(buf, t0, freqs, { amp = 0.08, attack = 0.25, decay = 0.9 } = {}) {
  const start = Math.floor(t0 * SR);
  for (let i = start; i < buf.length; i++) {
    const t = (i - start) / SR;
    const env = Math.min(1, t / attack) * Math.exp(-Math.max(0, t - attack) / decay);
    let s = 0;
    for (const f of freqs) s += Math.sin(2 * Math.PI * f * t) + Math.sin(2 * Math.PI * f * 1.004 * t);
    buf[i] += (amp * env * s) / freqs.length;
  }
}

// Rising sine glide under the N being drawn.
function sweep(buf, t0, dur, f0, f1, amp = 0.07) {
  const start = Math.floor(t0 * SR);
  const n = Math.floor(dur * SR);
  let phase = 0;
  for (let k = 0; k < n && start + k < buf.length; k++) {
    const x = k / n;
    phase += (2 * Math.PI * f0 * Math.pow(f1 / f0, x)) / SR;
    buf[start + k] += amp * Math.sin(Math.PI * x) * Math.sin(phase);
  }
}

// A few feedback echoes for a sense of space.
function space(buf, taps = [0.043, 0.067, 0.089, 0.121], gain = 0.22) {
  const out = Float32Array.from(buf);
  for (const d of taps) {
    const lag = Math.floor(d * SR);
    for (let i = lag; i < out.length; i++) out[i] += gain * out[i - lag];
  }
  return out;
}

function finish(buf) {
  let peak = 0;
  for (const s of buf) peak = Math.max(peak, Math.abs(s));
  const scale = peak > 0 ? 0.7 / peak : 1;
  const fade = Math.floor(0.08 * SR);
  return buf.map((s, i) => s * scale * Math.min(1, (buf.length - i) / fade));
}

function wav(samples) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s)) * 32767), i * 2));
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(SR, 24);
  h.writeUInt32LE(SR * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

const sounds = {
  // Splash: glide while the N draws, one bell per node (D major, rising), the amber fallback node a step higher,
  // then a warm chord as its halo spreads.
  splash: () => {
    const b = new Float32Array(Math.floor(2.6 * SR));
    sweep(b, 0.1, 0.75, 147, 294);
    [
      [0.22, 587],
      [0.44, 740],
      [0.66, 880],
      [0.88, 1109],
    ].forEach(([t, f], i) => bell(b, t, f, { amp: 0.16 + i * 0.02, decay: 0.35, ratio: 2, index: 1.6 }));
    pad(b, 1.15, [294, 440, 659, 740], { amp: 0.12, attack: 0.3, decay: 0.7 });
    bell(b, 1.15, 1480, { amp: 0.08, decay: 0.6, ratio: 3.5, index: 1.2 });
    return finish(space(b));
  },
  // Task finished: a rising fifth.
  done: () => {
    const b = new Float32Array(Math.floor(1.0 * SR));
    bell(b, 0, 880, { amp: 0.25, decay: 0.28, index: 1.8 });
    bell(b, 0.09, 1319, { amp: 0.25, decay: 0.4, index: 1.8 });
    return finish(space(b));
  },
  // Needs you: two quick, brighter blips on the same note.
  attention: () => {
    const b = new Float32Array(Math.floor(0.8 * SR));
    bell(b, 0, 1175, { amp: 0.25, decay: 0.12, ratio: 3.5, index: 2.2 });
    bell(b, 0.15, 1175, { amp: 0.25, decay: 0.2, ratio: 3.5, index: 2.2 });
    return finish(space(b));
  },
};

mkdirSync(OUT, { recursive: true });
for (const [name, make] of Object.entries(sounds)) {
  const file = path.join(OUT, `${name}.wav`);
  writeFileSync(file, wav(make()));
  console.log(`wrote ${path.relative(process.cwd(), file)}`);
}
