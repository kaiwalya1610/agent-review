'use strict';
// Turns narration lines into audio clips for the story's page to play. Nothing here makes a sound.
const fs = require('fs'), os = require('os'), path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { openRouterClip } = require('../walkthrough/voice');
const { redactText } = require('../walkthrough/agent');

const run = promisify(execFile);

// Narration is Markdown about code; read it the way a person would say it.
function speakable(text) {
  return String(text)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(```+\w*|#{1,6}\s|>(?!=)|[-*+]\s)/gm, '')
    .replace(/(?<!\w)\*\*|\*\*(?!\w)|~~|`/g, '') // 2**3 stays
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]*[^\s*])\*(?![\w*])/g, '$1$2')
    .replace(/!==?/g, ' is not ')
    .replace(/>=/g, ' at least ')
    .replace(/<=/g, ' at most ')
    .replace(/=>|→/g, ' to ')
    // Single letters around a dot are prose ("e.g."), unless it is a call.
    .replace(/(?<![\w$])([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)(\(\))?/g,
      (all, name, call) => call || /[\w$]{2}/.test(name) ? name.replace(/\./g, ' ') : all)
    .replace(/([\w$])\(\)/g, '$1')
    .replace(/\b_+|_+\b/g, '')
    .replace(/_+/g, ' ')
    .replace(/([a-z]{2})(?=[A-Z])/g, '$1 ')
    .replace(/([A-Z]{2})(?=[A-Z][a-z]{2})/g, '$1 ')
    .replace(/\[\[|\]\]/g, ' ') // `say` reads these as commands; last, so nothing can join up into them again
    .replace(/\s+/g, ' ')
    .trim();
}

// The Mac's own voice, into a file. Elsewhere there is none, and the page reads with the browser's voice.
async function sayClip(text, { localVoice }, signal) {
  if (process.platform !== 'darwin') return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vetted-voice-')), input = path.join(dir, 'line.txt'), output = path.join(dir, 'line.wav');
  try {
    fs.writeFileSync(input, text); // never as an argument, where it could be read as an option
    await run('/usr/bin/say', [...(localVoice ? ['-v', localVoice] : []), '-o', output, '--file-format=WAVE', '--data-format=LEI16@22050', '-f', input], { signal, killSignal: 'SIGKILL', timeout: 30000 });
    return fs.readFileSync(output);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// opts: the voice settings, { engine: 'local' | 'openrouter', localVoice, apiKey, model, voice, onError }.
// clip(text) resolves to a WAV, or null when this machine has no voice that can write one.
function createSpeech(opts, makers = {}) {
  const stop = new AbortController(), { openrouter = openRouterClip, local = sayClip } = makers;
  let failed = 0;
  return {
    async clip(line) {
      const text = speakable(redactText(line).text); // before the words are respelled: a key with its dashes gone is not recognised
      // Two failures in a row mean offline or out of credits: the local voice reads the rest.
      if (opts.engine === 'openrouter' && opts.apiKey && failed < 2) {
        try {
          const audio = await openrouter(text, opts, stop.signal);
          failed = 0;
          return Object.assign(audio, { paid: true });
        } catch (error) {
          stop.signal.throwIfAborted();
          if (++failed === 1) opts.onError(`${error.message}. Using the local voice.`);
        }
      }
      return local(text, opts, stop.signal);
    },
    dispose() { stop.abort(); },
  };
}

module.exports = { createSpeech, speakable };
