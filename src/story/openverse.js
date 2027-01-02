'use strict';
// Free pictures from Openverse for ordinary objects: one search, a pick by a model that reads images, and a saved copy.
// Only public-domain work is searched, and only api.openverse.org is ever contacted, never the sites that host the originals.
const fs = require('fs/promises'), path = require('path'), crypto = require('crypto');
const { isPicture } = require('./pictures');

const API = 'https://api.openverse.org/v1';
const MOST_BYTES = 20_000_000;
const FRESH = 30 * 86400000, MOST_ENTRIES = 300; // without a key there are only 10 searches a day

const plain = text => text.replace(/\s+/g, ' ').trim().toLowerCase();
const hash = text => crypto.createHash('sha1').update(text).digest('hex'); // file names never show the words
const passing = error => 'limit' in error && (!error.status || error.limit || error.status >= 500); // another time it may work
const fresh = kept => Date.now() - kept.made < FRESH;

// An error starts with "Openverse: "; a stop by the caller comes through as it is. No redirect may lead to another site.
async function request(at, { signal, ms = 15000, bytes, ...options } = {}) {
  try {
    const res = await fetch(API + at, { ...options, redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(ms), ...(signal ? [signal] : [])]) });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    return bytes ? Buffer.from(await res.arrayBuffer()) : await res.json();
  } catch (error) {
    signal?.throwIfAborted();
    throw Object.assign(new Error(`Openverse: ${error.message}`), { status: error.status, limit: error.status === 429 });
  }
}

// Width and height from the header of a PNG, JPEG or WebP. A JPEG is walked segment by segment: its EXIF can hold a smaller picture.
function sizeOf(b) {
  if (b.length < 30) return [];
  if (b[0] === 0x89) return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (b[0] === 0xff) {
    for (let i = 2; i + 9 < b.length && b[i] === 0xff; i += 2 + b.readUInt16BE(i + 2)) {
      if (b[i + 1] >= 0xc0 && b[i + 1] <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(b[i + 1])) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
    }
    return [];
  }
  const kind = b.toString('latin1', 12, 16);
  if (kind === 'VP8X') return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
  if (kind === 'VP8L') return [(b.readUInt32LE(21) & 0x3fff) + 1, (b.readUInt32LE(21) >>> 14 & 0x3fff) + 1];
  return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
}

function dress(picture, { shows, source }) {
  const [width, height] = sizeOf(picture), ratio = width / height; // unknown sizes count as square
  return Object.assign(picture, { shape: ratio > 1.25 ? 'wide' : ratio < .8 ? 'tall' : 'square', shows, source });
}

// Written beside and then renamed, as in saved.js. The name beside is random because two windows share this folder.
async function write(file, data) {
  const beside = `${file}.${crypto.randomBytes(4).toString('hex')}.new`;
  await fs.writeFile(beside, data, { mode: 0o600 });
  await fs.rename(beside, file);
}

// dir holds one <hash of the words>.json per search, and the pictures picked from it. keyOf() gives { id, secret } or null.
function createStock(dir, keyOf) {
  let held, queue = Promise.resolve();

  // One token for all requests until shortly before it expires. None, when it cannot be had: searching works without.
  async function bearer(signal) {
    const key = await keyOf().catch(() => null);
    if (!key) return null;
    if (held?.id !== key.id || Date.now() >= held.until) {
      const asked = { id: key.id, until: Infinity };
      const body = new URLSearchParams({ client_id: key.id, client_secret: key.secret, grant_type: 'client_credentials' });
      asked.token = request('/auth_tokens/token/', { method: 'POST', body, signal }).then(
        ({ access_token, expires_in }) => { asked.until = Date.now() + (expires_in - 60) * 1000; return access_token; },
        () => { asked.until = 0; return null; });
      held = asked;
    }
    return held.token;
  }

  async function ask(at, options) {
    const token = await bearer(options.signal);
    if (token) {
      try {
        return await request(at, { ...options, headers: { authorization: `Bearer ${token}` } });
      } catch (error) {
        if (error.status !== 401) throw error;
        held = null;
      }
    }
    return request(at, options);
  }

  async function search(words, signal) {
    const { results } = await ask(`/images/?${new URLSearchParams({ q: words, license: 'cc0,pdm', page_size: 20 })}`, { signal });
    return results.filter(r => !r.unstable__sensitivity?.length)
      .sort((a, b) => (b.category === 'illustration') - (a.category === 'illustration'))
      .slice(0, 6)
      .map(r => ({ id: r.id, source: { title: r.title, url: r.foreign_landing_url, licence: [r.license, r.license_version].filter(Boolean).join(' ').toUpperCase() } }));
  }

  async function fetchPicture(id, signal, full) {
    const picture = await ask(`/images/${encodeURIComponent(id)}/thumb/${full ? '?full_size=true&compressed=false' : ''}`, { signal, bytes: true, ms: full ? 30000 : 15000 });
    if (!isPicture(picture) || picture.length > MOST_BYTES) throw new Error('Openverse: no picture that can be used');
    return picture;
  }

  async function prune(keep) {
    const names = await fs.readdir(dir), entries = names.filter(n => n.endsWith('.json'));
    if (entries.length <= MOST_ENTRIES) return;
    const aged = await Promise.all(entries.filter(n => n !== `${keep}.json`).map(async n => ({ key: n.slice(0, -5), at: (await fs.stat(path.join(dir, n))).mtimeMs })));
    for (const { key } of aged.sort((a, b) => a.at - b.at).slice(0, entries.length - MOST_ENTRIES)) {
      await Promise.all(names.filter(n => n.startsWith(key)).map(n => fs.rm(path.join(dir, n), { force: true })));
    }
  }

  // The picture goes first, so an entry never names one that is not there yet.
  async function save(key, entry, name, picture) {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    if (picture) await write(path.join(dir, name), picture);
    await write(path.join(dir, `${key}.json`), JSON.stringify(entry));
    await prune(key);
  }

  async function lookUp(want, choose, signal, allowed) {
    const words = plain(want.find), shows = plain(want.shows), key = hash(words), name = `${key}-${hash(shows)}.picture`;
    const keep = picture => save(key, entry, name, picture).catch(() => {}); // not kept, but it can still be used
    let entry = await fs.readFile(path.join(dir, `${key}.json`), 'utf8').then(JSON.parse).catch(() => null); // missing or spoilt: search again
    const had = entry?.picks[hash(shows)];
    if (had?.source) {
      const picture = await fs.readFile(path.join(dir, name)).catch(() => null);
      if (picture) return dress(picture, had);
    } else if (had && fresh(had)) return null;

    await allowed(); // a saved picture needs nobody's leave: nothing is sent for it
    if (!entry || !fresh(entry)) {
      entry = { made: Date.now(), candidates: await search(words, signal), picks: entry?.picks || {} };
      await keep(); // before choosing: a search is not to be paid twice
    }
    await allowed();
    const got = await Promise.allSettled(entry.candidates.map(c => fetchPicture(c.id, signal)));
    signal.throwIfAborted();
    const seen = got.flatMap((g, i) => (g.status === 'fulfilled' ? [{ ...entry.candidates[i], picture: g.value }] : []));
    if (!seen.length) {
      if (got.length) throw (got.find(g => g.reason.limit) || got[0]).reason;
      return null;
    }
    const picked = await choose(seen.map(s => s.picture), want, signal);
    if (!picked) {
      if (got.some(g => g.status === 'rejected' && passing(g.reason))) return null; // the one that fits may be among those not seen
      entry.picks[hash(shows)] = { made: Date.now() };
      await keep();
      return null;
    }
    const one = seen[picked.index];
    const picture = await fetchPicture(one.id, signal, true).catch(() => one.picture);
    signal.throwIfAborted();
    const pick = { shows: picked.shows, source: one.source };
    entry.picks[hash(shows)] = pick;
    await keep(picture);
    return dress(picture, pick);
  }

  return {
    // One lookup at a time, so that two never search for the same words or write over each other's choice.
    // allowed() throws when nothing more may be sent, for example because pictures were switched off meanwhile.
    find(want, choose, signal, allowed = async () => {}) {
      const turn = queue.then(() => lookUp(want, choose, signal, allowed));
      queue = turn.catch(() => {});
      return turn;
    },
  };
}

// Openverse has no sign-up page, only this request. Nothing about the reader is sent but the email they typed.
async function register(email) {
  const body = JSON.stringify({ name: `Vetted ${crypto.randomBytes(4).toString('hex')}`, description: 'Finds public-domain pictures to illustrate explanations.', email });
  const { client_id, client_secret } = await request('/auth_tokens/register/', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  return { id: client_id, secret: client_secret };
}

module.exports = { createStock, register };
