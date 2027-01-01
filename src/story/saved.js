'use strict';
// Stories kept on this computer, one folder each: about.json for the list, story.json to open it, and any pictures and voice clips that were paid for.
const fs = require('fs/promises'), path = require('path'), crypto = require('crypto');

const ID = /^[0-9a-f-]{36}$/;
const SCENE = /^p\d+$/; // only pages of the script have pictures
const readJson = file => fs.readFile(file, 'utf8').then(JSON.parse);
// Written beside and then renamed, so closing the window halfway leaves the last good copy.
async function write(file, data) {
  await fs.writeFile(`${file}.new`, data, { mode: 0o600 });
  await fs.rename(`${file}.new`, file);
}
const writeJson = (file, value) => write(file, JSON.stringify(value));

function createShelf(dir) {
  const at = id => path.join(dir, id);
  return {
    async list() {
      const ids = (await fs.readdir(dir).catch(() => [])).filter(id => ID.test(id));
      const all = await Promise.all(ids.map(id => readJson(path.join(at(id), 'about.json')).then(about => ({ ...about, id }), () => null))); // one that cannot be read is left out
      return all.filter(Boolean).sort((a, b) => b.made - a.made);
    },
    async save(id, about, story, painted = {}) {
      await fs.mkdir(at(id), { recursive: true, mode: 0o700 });
      for (const [scene, bytes] of Object.entries(painted)) {
        const file = path.join(at(id), `${scene}.picture`);
        if (SCENE.test(scene) && !await fs.access(file).then(() => true, () => false)) await write(file, bytes); // a picture never changes
      }
      await writeJson(path.join(at(id), 'story.json'), story);
      await writeJson(path.join(at(id), 'about.json'), about);
    },
    async load(id) {
      const about = await readJson(path.join(at(id), 'about.json')), story = await readJson(path.join(at(id), 'story.json')), painted = {};
      for (const sc of story.scenes || []) {
        if (!sc.painted || !SCENE.test(sc.id)) continue;
        const bytes = await fs.readFile(path.join(at(id), `${sc.id}.picture`)).catch(() => null); // one that cannot be read is left out
        if (bytes) painted[sc.id] = bytes;
      }
      return { about, story, painted };
    },
    remove: id => fs.rm(at(id), { recursive: true, force: true }),
    // The same voice reading the same words is never paid for twice. wanted() turns false when the story is deleted while it is open.
    voice(id, speech, voice, wanted = () => true) {
      return {
        async clip(text) {
          const file = path.join(at(id), `${crypto.createHash('sha1').update(JSON.stringify([voice, text])).digest('hex')}.wav`);
          const kept = await fs.readFile(file).catch(() => null);
          if (kept?.length) return kept;
          const clip = await speech.clip(text);
          if (!clip?.paid || !wanted()) return clip;
          await fs.mkdir(at(id), { recursive: true, mode: 0o700 }).then(() => fs.writeFile(`${file}.new`, clip, { mode: 0o600 })).then(() => fs.rename(`${file}.new`, file)).catch(() => {}); // not kept, but it can still be heard
          if (!wanted()) await fs.rm(at(id), { recursive: true, force: true });
          return clip;
        },
        dispose: () => speech.dispose(),
      };
    },
  };
}

module.exports = { createShelf, ID };
