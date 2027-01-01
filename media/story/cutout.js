'use strict';
// Cuts a painted picture into its pieces, on bare pixel arrays. The notebook runs it in the browser, the tests in node.
(() => {
  const CLEAR = 16; // alpha below this is see-through
  const ALIKE = 60, EVEN = .8; // this share of the edge this close to its median is one colour
  const FLOOD = 90, HOLE = 45; // how close to that colour is background: from the edge, and closed in by an object
  const VIVID = 120, DARKEST = .45, SHADE = 45; // a colour this strong may also be shaded: down to this share of it, and this close to it
  const ASKED = [255, 0, 255], TILED = .2, SEAM = 3; // the colour pictures.js asks for; this share of it inside another edge makes that edge a frame; how far the two mix
  const SOLID = 200; // an edge pixel this far from the colour has none of it mixed in
  const HOLE_SHARE = .0001, SLIVER = [8, .0005], SPECK_SHARE = .00006, BIG_SHARE = .005, LINE_SHARE = .06, RUN_TOGETHER = 1.35;

  const far = (data, p, key) => Math.hypot(data[p] - key[0], data[p + 1] - key[1], data[p + 2] - key[2]);
  const vivid = key => Math.max(...key) - Math.min(...key) > VIVID;
  // Image models like to put a soft shadow on the background, also when told not to: the same colour, only darker.
  function shaded(data, p, key) {
    const share = (data[p] * key[0] + data[p + 1] * key[1] + data[p + 2] * key[2]) / (key[0] ** 2 + key[1] ** 2 + key[2] ** 2);
    return share >= DARKEST && share < 1 && far(data, p, key.map(c => c * share)) <= SHADE;
  }

  function cutPieces({ data, width, height }, { cols, rows, count, seeThrough }) {
    const gone = seeThrough && background(data, width, height);
    if (!gone) return crops(data, width, height, cols, rows, count);
    if (gone.key) soften(data = new Uint8ClampedArray(data), width, height, gone);
    return pieces(data, width, height, gone.mask, cols, rows, count);
  }

  function crops(data, width, height, cols, rows, count) {
    const cw = width / cols, ch = height / rows, trim = cols * rows > 1 ? .015 : 0; // a sheet has no line along the cells
    return Array.from({ length: count }, (_, i) => {
      const c = i % cols, r = Math.floor(i / cols);
      const x = Math.round((c + trim) * cw), y = Math.round((r + trim) * ch), w = Math.round((c + 1 - trim) * cw) - x, h = Math.round((r + 1 - trim) * ch) - y;
      const out = new Uint8ClampedArray(w * h * 4);
      for (let line = 0; line < h; line++) { const from = ((y + line) * width + x) * 4; out.set(data.subarray(from, from + w * 4), line * w * 4); }
      return { data: out, width: w, height: h, cut: false };
    });
  }

  const middleOf = (data, pixels) => [0, 1, 2].map(c => Uint8Array.from(pixels, i => data[i * 4 + c]).sort()[pixels.length >> 1]);

  // What is not part of any object: { mask, key }, or null when the picture has no background that can be told apart.
  function background(data, width, height) {
    const n = width * height, edge = [];
    for (let x = 0; x < width; x++) edge.push(x, n - width + x);
    for (let y = 1; y < height - 1; y++) edge.push(y * width, y * width + width - 1);
    const mask = new Uint8Array(n);
    if (edge.filter(i => data[i * 4 + 3] < CLEAR).length >= edge.length / 2) {
      for (let i = 0; i < n; i++) mask[i] = data[i * 4 + 3] < CLEAR;
      return { mask, key: null };
    }
    const key = middleOf(data, edge);
    if (edge.filter(i => far(data, i * 4, key) <= ALIKE).length < edge.length * EVEN) return null;
    flood(data, width, height, key, mask, edge);
    if (vivid(key)) return { mask, key };
    // Some models paint the colour as tiles, with a frame and gutters of white around them. The frame is off now; the tiles are next.
    const tiles = [];
    for (let i = 0; i < n; i++) if (far(data, i * 4, ASKED) <= FLOOD) tiles.push(i);
    if (tiles.length < n * TILED) return { mask, key };
    const painted = middleOf(data, tiles); // seldom exactly what was asked for
    flood(data, width, height, painted, mask, grow(mask, width, height, SEAM));
    return { mask, key: painted };
  }

  // Makes the mask this much wider, and returns the pixels it gained.
  function grow(mask, width, height, by) {
    const gained = [], was = mask.slice();
    for (let i = 0; i < was.length; i++) {
      if (was[i]) continue;
      const x = i % width, y = (i - x) / width;
      let near = false;
      for (let v = Math.max(0, y - by); v <= Math.min(height - 1, y + by) && !near; v++) for (let u = Math.max(0, x - by); u <= Math.min(width - 1, x + by) && !near; u++) near = !!was[v * width + u];
      if (near) { mask[i] = 1; gained.push(i); }
    }
    return gained;
  }

  // Removes the colour from the edge inwards, then the areas of it that an object closes in.
  function flood(data, width, height, key, mask, edge) { // edge: where to start; what is masked already is only passed on from
    const n = width * height, stack = new Int32Array(n), strong = vivid(key);
    let top = 0;
    const around = (i, take) => {
      const x = i % width;
      if (x) take(i - 1);
      if (x < width - 1) take(i + 1);
      if (i >= width) take(i - width);
      if (i < n - width) take(i + width);
    };
    const outside = i => { if (!mask[i] && (far(data, i * 4, key) <= FLOOD || (strong && shaded(data, i * 4, key)))) { mask[i] = 1; stack[top++] = i; } };
    for (const i of edge) if (mask[i]) around(i, outside); else outside(i);
    while (top) around(stack[--top], outside);

    // White or grey closed in by an object is as likely a part of it, so only a strong colour is taken out there.
    if (!strong) return;
    // It needs enough of the bright colour itself: a dark purple part of an object only looks like its shadow.
    // Of the colour that was asked for a sliver goes as well, however dark: the model was told that no object has any of it.
    const seen = new Uint8Array(n), asked = Math.hypot(...key.map((v, c) => v - ASKED[c])) <= FLOOD;
    let size = 0, bright = 0;
    const inside = i => {
      if (seen[i] || mask[i]) return;
      const same = far(data, i * 4, key) <= HOLE;
      if (!same && !shaded(data, i * 4, key)) return;
      seen[i] = 1; stack[size++] = i; bright += same;
    };
    for (let i = 0; i < n; i++) {
      size = bright = 0;
      inside(i);
      for (let next = 0; next < size; next++) around(stack[next], inside);
      if (bright > n * HOLE_SHARE || (asked && size > SLIVER[0] && size < n * SLIVER[1])) for (let k = 0; k < size; k++) mask[stack[k]] = 1;
    }
  }

  // A pixel next to the background is a mix of the object and the key colour: make it that much see-through, and take
  // the colour out, so no rim of it is left. What a strong colour still leaves behind next to a shadow is made grey.
  function soften(data, width, height, { mask, key }) {
    const n = width * height, row = new Uint8Array(n), near = new Uint8Array(n), strong = vivid(key); // near: within 2 px of the background
    const middle = (Math.max(...key) + Math.min(...key)) / 2, high = [0, 1, 2].filter(c => key[c] > middle), low = [0, 1, 2].filter(c => key[c] <= middle);
    for (let i = 0; i < n; i++) if (mask[i]) for (let x = i % width, k = Math.max(0, x - 2); k <= Math.min(width - 1, x + 2); k++) row[i - x + k] = 1;
    for (let i = 0; i < n; i++) if (row[i]) for (let k = -2; k <= 2; k++) near[i + k * width] = 1; // outside the array is ignored
    for (let i = 0; i < n; i++) {
      if (mask[i] || !near[i]) continue;
      const p = i * 4, a = Math.min(1, far(data, p, key) / SOLID);
      if (a === 1) continue;
      for (let c = 0; c < 3; c++) data[p + c] = a ? (data[p + c] - (1 - a) * key[c]) / a : 0;
      data[p + 3] = a * 255;
      const spill = strong ? Math.min(...high.map(c => data[p + c])) - Math.max(...low.map(c => data[p + c])) : 0;
      if (spill > 0) for (const c of high) data[p + c] -= spill;
    }
  }

  // Connected shapes, each given to the grid cell its middle is in, so an object that leans over a line stays whole.
  function pieces(data, width, height, mask, cols, rows, count) {
    const n = width * height, cw = width / cols, ch = height / rows, grid = cols * rows > 1;
    const of = new Int32Array(n), stack = new Int32Array(n), shapes = [null]; // of: which shape a pixel is in, 0 for none
    const cell = (x, y) => Math.floor(y / ch) * cols + Math.floor(x / cw);
    for (let start = 0; start < n; start++) {
      if (mask[start] || of[start]) continue;
      const id = shapes.length;
      let size = 0, sx = 0, sy = 0, left = width, right = 0, up = height, down = 0;
      of[stack[size++] = start] = id;
      for (let next = 0; next < size; next++) {
        const i = stack[next], x = i % width, y = (i - x) / width;
        sx += x; sy += y;
        left = Math.min(left, x); right = Math.max(right, x); up = Math.min(up, y); down = Math.max(down, y);
        for (let v = Math.max(0, y - 1); v <= Math.min(height - 1, y + 1); v++) for (let u = Math.max(0, x - 1); u <= Math.min(width - 1, x + 1); u++) {
          const j = v * width + u;
          if (!mask[j] && !of[j]) of[stack[size++] = j] = id;
        }
      }
      const x = sx / size, y = sy / size;
      // Thin, and as long as the picture: a line some models draw between the objects of a sheet.
      const divider = grid && size < n * LINE_SHARE && (right - left + 1 > width * .98 || down - up + 1 > height * .98);
      shapes.push(size < n * SPECK_SHARE || divider ? null : {
        x, y, down, big: size >= n * BIG_SHARE, to: grid ? cell(x, y) : 0, centred: Math.abs(x / cw % 1 - .5) < .35 && Math.abs(y / ch % 1 - .5) < .35,
        // Wider or taller than one object can be: several run together, so they part at the lines.
        wide: cols > 1 && right - left + 1 > RUN_TOGETHER * cw, tall: rows > 1 && down - up + 1 > RUN_TOGETHER * ch,
      });
    }
    if (grid && !settle(shapes.filter(Boolean), count)) return Array(count).fill(null);

    const boxes = Array(count).fill(null), owner = new Int16Array(n).fill(-1);
    for (let i = 0; i < n; i++) {
      const s = shapes[of[i]];
      if (!s) continue;
      const x = i % width, y = (i - x) / width, to = s.wide || s.tall ? cell(s.wide ? x : s.x, s.tall ? y : s.y) : s.to;
      if (to >= count) continue;
      owner[i] = to;
      const b = boxes[to] ||= { left: x, right: x, up: y, down: y };
      b.left = Math.min(b.left, x); b.right = Math.max(b.right, x); b.down = y;
    }
    return boxes.map((b, to) => {
      if (!b) return null;
      const x0 = b.left - 2, y0 = b.up - 2, w = b.right - b.left + 5, h = b.down - b.up + 5, out = new Uint8ClampedArray(w * h * 4);
      for (let y = b.up; y <= b.down; y++) for (let x = b.left; x <= b.right; x++) {
        const i = y * width + x;
        if (owner[i] === to) out.set(data.subarray(i * 4, i * 4 + 4), ((y - y0) * w + x - x0) * 4);
      }
      return { data: out, width: w, height: h, cut: true };
    });
  }

  // A sheet may come back on another grid than was asked for: objects share a cell while another cell is empty, or stand on
  // the lines. With the right number of objects they are taken in reading order. False: no name can be trusted.
  function settle(shapes, count) {
    if (shapes.some(s => s.wide || s.tall)) return true;
    const big = shapes.filter(s => s.big), sure = new Set(big.filter(s => s.centred && s.to < count).map(s => s.to)).size;
    // All near the middle of a cell: the right grid, also when one object has two parts and another was left out.
    if (sure >= Math.min(count, big.length) || big.every(s => s.centred)) return true;
    if (big.length !== count) return false;
    let row = 0;
    big.sort((a, b) => a.y - b.y).forEach((s, i) => { s.row = i && s.y > big[i - 1].down ? ++row : row; });
    big.sort((a, b) => a.row - b.row || a.x - b.x).forEach((s, i) => { s.to = i; });
    const away = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    for (const s of shapes) if (!s.big) s.to = big.reduce((a, b) => (away(s, b) < away(s, a) ? b : a)).to;
    return true;
  }

  if (typeof module === 'object') module.exports = { cutPieces };
  else window.cutout = { cutPieces };
})();
