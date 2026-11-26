'use strict';
// Answers kept per change, in workspace storage, so "Why?" again is instant.
const fs = require('fs/promises'), path = require('path');

class ExplainCache {
  constructor(file) {
    this.file = file;
    this.map = new Map(); // insertion order = age
    this.chain = Promise.resolve();
  }
  async load() {
    try {
      const data = JSON.parse(await fs.readFile(this.file, 'utf8'));
      this.map = new Map(Array.isArray(data.entries) ? data.entries.filter(e => Array.isArray(e) && e[1] && typeof e[1].markdown === 'string') : []);
    } catch { this.map = new Map(); }
  }
  get(key) { return this.map.get(key); }
  set(key, { markdown, provider }) {
    this.map.delete(key);
    this.map.set(key, { markdown, provider, time: Date.now() });
    while (this.map.size > ExplainCache.MAX) this.map.delete(this.map.keys().next().value);
    return this.save();
  }
  delete(key) {
    this.map.delete(key);
    return this.save();
  }
  save() {
    const text = JSON.stringify({ entries: [...this.map] });
    this.chain = this.chain.catch(() => {}).then(async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
      await fs.writeFile(`${this.file}.tmp`, text, { mode: 0o600 });
      await fs.rename(`${this.file}.tmp`, this.file);
    });
    return this.chain;
  }
}
ExplainCache.MAX = 200;

module.exports = { ExplainCache };
