// Records every guidance line (src/lib/voiceLines.js) with Kokoro-82M, an Apache-2.0 speech model,
// and writes compact AAC clips to public/voice/. Run once after changing the script. macOS (afconvert).
// Setup: npm install kokoro-js in any folder, then:
//   KOKORO=/path/to/node_modules/kokoro-js/dist/kokoro.js node scripts/build-voice.mjs [voice] [only,these,ids]
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { LINES } from '../src/lib/voiceLines.js';

const run = promisify(execFile);
const { KokoroTTS } = await import(process.env.KOKORO || 'kokoro-js');
const voice = process.argv[2] || 'af_heart', only = process.argv[3]?.split(',');
const out = new URL('../public/voice/', import.meta.url).pathname;
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rr-voice-'));
await fs.mkdir(out, { recursive: true });
const tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype: 'fp32', device: 'cpu' });

function wav(x, rate) {
  const b = Buffer.alloc(44 + x.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(x.length * 2, 40);
  x.forEach((v, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2));
  return b;
}
let total = 0, n = 0;
for (const [id, text] of Object.entries(LINES)) {
  if (only && !only.includes(id)) continue;
  // emergencies are spoken a touch slower
  const { audio, sampling_rate: rate } = await tts.generate(text, { voice, speed: /^(sos|check-in|hz)/.test(id) ? 0.88 : 0.93 });
  let a = 0, z = audio.length - 1;
  while (a < z && Math.abs(audio[a]) < 0.006) a++;
  while (z > a && Math.abs(audio[z]) < 0.006) z--;
  const x = Array.from(audio.slice(Math.max(0, a - rate * 0.04), Math.min(audio.length, z + rate * 0.16)));
  const loud = x.filter((v) => Math.abs(v) > 0.01), rms = Math.sqrt(loud.reduce((s, v) => s + v * v, 0) / loud.length), peak = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const gain = Math.min(0.13 / rms, 0.92 / peak); // even loudness from clip to clip
  const f = path.join(tmp, 'x.wav');
  await fs.writeFile(f, wav(x.map((v) => v * gain), rate));
  await run('afconvert', ['-f', 'm4af', '-d', 'aac', '-b', '32000', '-q', '127', f, path.join(out, `${id.replace('@', '-at-')}.m4a`)]);
  total += x.length / rate; n++;
}
console.log(`${n} clips, ${Math.round(total)} s of speech, voice ${voice}`);
