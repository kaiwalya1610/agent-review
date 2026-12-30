'use strict';
// Spoken narration for tours. Adapted from mcp-walkthrough's tts.ts
// (MIT, Copyright (c) 2026 Stefan Nitu; see walkthrough/NOTICE).
// Text and voice names reach the speech programs over stdin and the
// environment, never inside a command line, so nothing in them runs.
const { spawn, execFile } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const { redactText } = require('./agent');

const OPENROUTER_SPEECH = 'https://openrouter.ai/api/v1/audio/speech';
const OPENROUTER_VOICES = 'https://openrouter.ai/api/v1/models?output_modalities=speech';

let proc = null;
let generation = 0;

function stripMarkdown(text) {
  const code = []; // set aside, so that a * in code is not taken for emphasis
  return String(text ?? '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`([^`]+)`/g, (_, c) => `\0${code.push(c) - 1}\0`)
    .replace(/\*\*(?=\S)([^*]*[^*\s])\*\*/g, '$1')
    .replace(/\*(?=\S)([^*]*[^*\s])\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^[-*+]\s+/gm, '')
    .replace(/^\d+\.\s+/gm, '')
    .replace(/^>\s+/gm, '')
    .replace(/\0(\d+)\0/g, (_, i) => code[i])
    .replace(/\s+/g, ' ')
    .trim();
}

// Resolves true only when the program ran to the end: a stop, a missing
// program or a failure all resolve false, so nothing advances on them.
function run(cmd, args, { input, env } = {}) {
  return new Promise(resolve => {
    const p = proc = spawn(cmd, args, { stdio: [input == null ? 'ignore' : 'pipe', 'ignore', 'ignore'], env: { ...process.env, ...env }, windowsHide: true });
    p.on('error', () => { if (proc === p) proc = null; resolve(false); });
    p.on('close', code => { if (proc === p) proc = null; resolve(code === 0); });
    if (input != null) {
      p.stdin.on('error', () => {}); // a killed player closes its stdin early
      p.stdin.end(input);
    }
  });
}

const powershell = script => ['powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]];

const WORDS_PER_MINUTE = 175; // what say and espeak read at when nothing is set

function speakLocal(text, voice, speed) {
  const named = voice ? ['-v', voice] : [], wpm = String(Math.round(WORDS_PER_MINUTE * speed));
  if (process.platform === 'darwin') return run('say', [...named, ...(speed === 1 ? [] : ['-r', wpm]), '-f', '-'], { input: text });
  if (process.platform === 'linux') return run('espeak', [...named, ...(speed === 1 ? [] : ['-s', wpm]), '--stdin'], { input: text });
  if (process.platform === 'win32') {
    const [cmd, args] = powershell('[Console]::InputEncoding = [Text.Encoding]::UTF8; Add-Type -AssemblyName System.Speech; '
      + '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; if ($env:VETTED_VOICE) { $s.SelectVoice($env:VETTED_VOICE) }; '
      + '$s.Rate = [int]$env:VETTED_RATE; $s.Speak([Console]::In.ReadToEnd())');
    // Windows counts from -10 to 10, a third of the speed to three times it.
    return run(cmd, args, { input: text, env: { VETTED_VOICE: voice || '', VETTED_RATE: String(Math.round(10 * Math.log(speed) / Math.log(3))) } });
  }
  return Promise.resolve(false);
}

function playFile(file, speed) {
  if (process.platform === 'darwin') return run('afplay', speed === 1 ? [file] : ['-r', String(speed), '-q', '1', file]);
  if (process.platform === 'linux') return run('ffplay', ['-nodisp', '-autoexit', '-loglevel', 'quiet', '-af', `atempo=${speed}`, file]);
  if (process.platform === 'win32') {
    const [cmd, args] = powershell('Add-Type -AssemblyName presentationCore; $p = New-Object System.Windows.Media.MediaPlayer; '
      + '$p.Open([Uri]$env:VETTED_CLIP); $n = 0; while (-not $p.NaturalDuration.HasTimeSpan -and $n -lt 100) { Start-Sleep -Milliseconds 50; $n++ }; '
      + 'if (-not $p.NaturalDuration.HasTimeSpan) { exit 1 }; $p.SpeedRatio = [double]$env:VETTED_SPEED; $p.Play(); Start-Sleep -Milliseconds ([int]($p.NaturalDuration.TimeSpan.TotalMilliseconds / $p.SpeedRatio) + 200)');
    return run(cmd, args, { env: { VETTED_CLIP: file, VETTED_SPEED: String(speed) } });
  }
  return Promise.resolve(false);
}

// Players need a header to know what raw 16-bit audio is. The type reads "audio/pcm;rate=24000;channels=1".
function wav(pcm, type) {
  const rate = Number(/rate=(\d+)/.exec(type)?.[1] || 24000), channels = Number(/channels=(\d+)/.exec(type)?.[1] || 1);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(channels, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * channels * 2, 28);
  head.writeUInt16LE(channels * 2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

// The speech models and the voices each one has. Public, so no key is sent.
async function openRouterModels() {
  const res = await fetch(OPENROUTER_VOICES, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()).data.map(m => ({ id: m.id, voices: m.supported_voices || [] })).sort((a, b) => a.id.localeCompare(b.id));
}

// Known secrets are removed before the text leaves the machine: before stripping, which can
// join a key to the word beside it, and after, which can uncover one that markdown split up.
async function openRouterClip(text, opts, signal) {
  // redactText leaves a value followed by a dot alone, as in code. Here that dot ends a sentence.
  const plain = stripMarkdown(redactText(text).text).replace(/\.(?=\s|$)/g, ' .');
  const input = redactText(plain).text.replace(/ \.(?=\s|$)/g, '.');
  const res = await fetch(OPENROUTER_SPEECH, {
    method: 'POST',
    signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
    headers: { authorization: `Bearer ${opts.apiKey}`, 'content-type': 'application/json' },
    // Every model gives pcm; mp3 is refused by some, Gemini among them. Some models have no voices to name.
    body: JSON.stringify({ model: opts.model, input, ...(opts.voice ? { voice: opts.voice } : {}), response_format: 'pcm' }),
  });
  if (!res.ok) {
    const why = (await res.json().catch(() => null))?.error?.message; // not every error page is JSON
    throw new Error(`OpenRouter: ${why ? String(why).slice(0, 200).replace(/\.$/, '') : `HTTP ${res.status}`}`);
  }
  return wav(Buffer.from(await res.arrayBuffer()), res.headers?.get('content-type'));
}

// Clips already made or being made, kept until stop() so that none is paid for twice.
const clips = new Map();
function clipFor(text, opts) {
  const key = JSON.stringify([opts.model, opts.voice, text]);
  if (!clips.has(key)) {
    const ac = new AbortController(), audio = openRouterClip(text, opts, ac.signal);
    clips.set(key, { ac, audio });
    audio.catch(() => { if (clips.get(key)?.audio === audio) clips.delete(key); }); // so the next ask tries again
  }
  return clips.get(key).audio;
}
// Has the speech for the next stops made while this one is heard. The local voice starts at once and needs none.
function prepare(texts, opts) {
  if (opts.engine === 'openrouter' && opts.apiKey) for (const text of texts) clipFor(text, opts);
}

async function speakOpenRouter(text, opts, speed, isCurrent) {
  const audio = await clipFor(text, opts);
  if (!isCurrent()) return false;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vetted-voice-'));
  const file = path.join(dir, 'clip.wav');
  fs.writeFileSync(file, audio);
  const played = await playFile(file, speed);
  fs.rmSync(dir, { recursive: true, force: true });
  return played;
}

// Cuts off whatever is playing, and keeps audio still being made from playing later. Prepared clips stay.
function cut() {
  generation++;
  if (proc) proc.kill();
  proc = null;
}
// Ends the narration: also stops making clips and drops the ones made.
function stop() {
  cut();
  for (const { ac } of clips.values()) ac.abort();
  clips.clear();
}

// Reads text aloud. Resolves true only if it was heard to the end.
// opts: { engine: 'local' | 'openrouter', speed, localVoice, apiKey, model, voice, onError }
async function speak(text, opts = {}) {
  cut();
  const gen = generation;
  const isCurrent = () => gen === generation;
  const spoken = stripMarkdown(text), speed = opts.speed || 1;
  if (!spoken) return false;
  if (opts.engine === 'openrouter' && opts.apiKey) {
    const played = await speakOpenRouter(text, opts, speed, isCurrent).catch(err => {
      if (isCurrent() && opts.onError) opts.onError(`${err.message}. Using the local voice.`);
      return false;
    });
    // Offline, out of credits or no audio player: the local voice reads it instead.
    if (!isCurrent()) return false;
    if (played) return true;
  }
  const heard = await speakLocal(spoken, opts.localVoice, speed);
  if (!isCurrent()) return false;
  if (!heard && opts.onError) opts.onError('The local voice could not read this stop. Check the name in agentReview.voice.localVoice, and on Linux that espeak is installed.');
  return heard;
}

// What `say -v ?` prints. macOS lists the same voice now as "Samantha", now as "Samantha
// (English (US))", and reads with the default voice when the long form is not the current one.
// The short name always works, so it is used unless several languages share it.
function parseVoices(out) {
  const listed = new Map();
  for (const m of String(out || '').matchAll(/^(.+?)\s+([a-z]{2,3}[_-]\S+)\s+#/gm)) listed.set(m[1], m[2]);
  const short = name => name.replace(/ \([^()]+ \([^()]+\)\)$/, '');
  const uses = {};
  for (const name of listed.keys()) uses[short(name)] = (uses[short(name)] || 0) + 1;
  return [...listed].map(([name, lang]) => ({ name: uses[short(name)] === 1 ? short(name) : name, lang }));
}

// The voices installed on a Mac, for the settings list. Elsewhere the name is typed in.
let voices = null;
function localVoices() {
  return voices ||= process.platform !== 'darwin' ? Promise.resolve([])
    : new Promise(resolve => { execFile('say', ['-v', '?'], (err, out) => resolve(parseVoices(out))); });
}

module.exports = { speak, prepare, cut, stop, openRouterClip, stripMarkdown, run, localVoices, parseVoices, openRouterModels, wav };
