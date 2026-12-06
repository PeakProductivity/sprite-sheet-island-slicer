/**
 * sprite-sheet-island-slicer
 * Zero-dependency ESM engine for:
 * - Iterative BFS alpha-island detection (8-connected, call-stack safe)
 * - Uniform grid slicing (cols/rows or tileW/tileH, margins & spacing)
 * - GPU Power-of-Two, uncompressed RGBA8 VRAM, and wasted pixel ratio auditing
 * - Safely escaped TexturePacker JSON, CSS Sprites, and Godot 4 .tres exporters
 *
 * Interactive browser-local workbench: https://apps66.com/sprite-sheet-slicer
 */

function assertPositiveInt(value, name) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer, got ${value}`);
  }
}

function toNonNegInt(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.floor(n));
}

function toPosInt(value, fallback = 1) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.floor(n);
}

/**
 * Returns true if n is a positive integer power of two.
 */
export function isPowerOfTwo(n) {
  if (!Number.isInteger(n) || n <= 0) return false;
  if (n <= 0x7fffffff) {
    return (n & (n - 1)) === 0;
  }
  return Math.log2(n) % 1 === 0;
}

/**
 * Returns the smallest power of two >= n (minimum 1).
 */
export function nextPowerOfTwo(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 1) return 1;
  const target = Math.ceil(v);
  let p = 1;
  while (p < target) p *= 2;
  return p;
}

/**
 * Checks whether any pixel in an RGBA buffer rectangle exceeds alphaThreshold.
 */
export function hasVisiblePixel(rgba, imgW, imgH, rx, ry, rw, rh, alphaThreshold = 0) {
  if (!rgba || rgba.length < imgW * imgH * 4) return false;
  const x0 = Math.max(0, Math.floor(rx));
  const y0 = Math.max(0, Math.floor(ry));
  const x1 = Math.min(imgW, Math.floor(rx + rw));
  const y1 = Math.min(imgH, Math.floor(ry + rh));
  for (let y = y0; y < y1; y++) {
    const rowOff = y * imgW * 4;
    for (let x = x0; x < x1; x++) {
      if (rgba[rowOff + x * 4 + 3] > alphaThreshold) {
        return true;
      }
    }
  }
  return false;
}

function boxesWithinGap(a, b, gap) {
  return !(
    a.x + a.w + gap < b.x ||
    b.x + b.w + gap < a.x ||
    a.y + a.h + gap < b.y ||
    b.y + b.h + gap < a.y
  );
}

function mergeNearbyBoxes(boxes, mergeGap) {
  if (mergeGap <= 0 || boxes.length <= 1) return boxes;
  let list = boxes.map((b) => ({
    x: b.x,
    y: b.y,
    w: b.w,
    h: b.h,
    pixels: b.pixels,
  }));

  let changed = true;
  let pass = 0;
  while (changed && pass < 24) {
    changed = false;
    pass++;
    for (let i = 0; i < list.length; i++) {
      if (!list[i]) continue;
      for (let j = i + 1; j < list.length; j++) {
        if (!list[j]) continue;
        if (boxesWithinGap(list[i], list[j], mergeGap)) {
          const minX = Math.min(list[i].x, list[j].x);
          const minY = Math.min(list[i].y, list[j].y);
          const maxX = Math.max(list[i].x + list[i].w, list[j].x + list[j].w);
          const maxY = Math.max(list[i].y + list[i].h, list[j].y + list[j].h);
          list[i] = {
            x: minX,
            y: minY,
            w: maxX - minX,
            h: maxY - minY,
            pixels: (list[i].pixels || 0) + (list[j].pixels || 0),
          };
          list[j] = null;
          changed = true;
        }
      }
    }
    if (changed) {
      list = list.filter(Boolean);
    }
  }
  return list;
}

function sortBoxesTopToBottomLeftToRight(boxes) {
  if (boxes.length <= 1) return boxes.slice();
  const sorted = boxes.slice().sort((a, b) => a.y - b.y || a.x - b.x);
  const heights = sorted.map((b) => b.h).sort((a, b) => a - b);
  const medianH = heights[Math.floor(heights.length / 2)] || 16;
  const rowTolerance = Math.max(4, Math.floor(medianH * 0.55));

  const rows = [];
  for (const box of sorted) {
    const bMidY = box.y + box.h / 2;
    let placed = false;
    for (const row of rows) {
      const overlapY = Math.min(row.maxY, box.y + box.h) - Math.max(row.minY, box.y);
      if (Math.abs(bMidY - row.midY) <= rowTolerance || overlapY > Math.min(row.avgH, box.h) * 0.35) {
        row.items.push(box);
        row.minY = Math.min(row.minY, box.y);
        row.maxY = Math.max(row.maxY, box.y + box.h);
        row.midY = (row.minY + row.maxY) / 2;
        placed = true;
        break;
      }
    }
    if (!placed) {
      rows.push({
        minY: box.y,
        maxY: box.y + box.h,
        midY: bMidY,
        avgH: box.h,
        items: [box],
      });
    }
  }

  rows.sort((a, b) => a.minY - b.minY);
  const ordered = [];
  for (const row of rows) {
    row.items.sort((a, b) => a.x - b.x || a.y - b.y);
    for (const item of row.items) {
      ordered.push(item);
    }
  }
  return ordered;
}

/**
 * Detect connected opaque sprite islands in an RGBA pixel buffer using a
 * preallocated iterative 8-connected BFS flood fill (never recurses on stack).
 *
 * @param {Uint8Array|Uint8ClampedArray} rgba - Raw RGBA8 pixel data (length >= width * height * 4)
 * @param {number} width - Image width in pixels
 * @param {number} height - Image height in pixels
 * @param {object} [options]
 * @param {number} [options.alphaThreshold=10] - Pixels with alpha > threshold count as foreground
 * @param {number} [options.padding=0] - Pixel padding added around each box, clamped to bounds
 * @param {number} [options.minPixels=1] - Minimum connected foreground pixels to keep an island
 * @param {number} [options.mergeGap=0] - Merge separate boxes within N pixels before filtering
 * @param {number} [options.minSize=1] - Minimum bounding box width and height in pixels
 * @param {string} [options.namePrefix='sprite_'] - Frame name prefix
 * @param {number} [options.maxFrames=4096] - Maximum number of returned frames
 * @returns {Array<{index:number,name:string,x:number,y:number,w:number,h:number,pixels:number,included:boolean}>}
 */
export function detectAlphaIslands(rgba, width, height, options = {}) {
  assertPositiveInt(width, 'width');
  assertPositiveInt(height, 'height');
  const totalPixels = width * height;
  if (!rgba || typeof rgba.length !== 'number' || rgba.length < totalPixels * 4) {
    throw new TypeError(`rgba buffer must have at least ${totalPixels * 4} bytes`);
  }

  const alphaThreshold = typeof options.alphaThreshold === 'number' && Number.isFinite(options.alphaThreshold)
    ? Math.max(0, Math.min(254, options.alphaThreshold))
    : 10;
  const padding = toNonNegInt(options.padding, 0);
  const minPixels = toPosInt(options.minPixels, 1);
  const mergeGap = toNonNegInt(options.mergeGap, 0);
  const minSize = toPosInt(options.minSize, 1);
  const namePrefix = typeof options.namePrefix === 'string' && options.namePrefix ? options.namePrefix : 'sprite_';
  const maxFrames = options.maxFrames === Infinity ? Infinity : toPosInt(options.maxFrames, 4096);

  const mask = new Uint8Array(totalPixels);
  for (let p = 0; p < totalPixels; p++) {
    if (rgba[p * 4 + 3] > alphaThreshold) {
      mask[p] = 1;
    }
  }

  const visited = new Uint8Array(totalPixels);
  const queue = new Int32Array(totalPixels);
  const rawBoxes = [];

  for (let idx = 0; idx < totalPixels; idx++) {
    if (!mask[idx] || visited[idx]) continue;

    let head = 0;
    let tail = 0;
    queue[tail++] = idx;
    visited[idx] = 1;

    const startX = idx % width;
    const startY = (idx - startX) / width;
    let minX = startX;
    let maxX = startX;
    let minY = startY;
    let maxY = startY;
    let pixelCount = 0;

    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % width;
      const cy = (cur - cx) / width;
      pixelCount++;

      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;

      const yMin = cy > 0 ? cy - 1 : 0;
      const yMax = cy + 1 < height ? cy + 1 : height - 1;
      const xMin = cx > 0 ? cx - 1 : 0;
      const xMax = cx + 1 < width ? cx + 1 : width - 1;

      for (let ny = yMin; ny <= yMax; ny++) {
        const rowBase = ny * width;
        for (let nx = xMin; nx <= xMax; nx++) {
          if (nx === cx && ny === cy) continue;
          const nIdx = rowBase + nx;
          if (mask[nIdx] && !visited[nIdx]) {
            visited[nIdx] = 1;
            queue[tail++] = nIdx;
          }
        }
      }
    }

    rawBoxes.push({
      x: minX,
      y: minY,
      w: maxX - minX + 1,
      h: maxY - minY + 1,
      pixels: pixelCount,
    });
  }

  const merged = mergeNearbyBoxes(rawBoxes, mergeGap);
  const filtered = merged.filter((b) => b.pixels >= minPixels && b.w >= minSize && b.h >= minSize);
  const ordered = sortBoxesTopToBottomLeftToRight(filtered);
  const limited = ordered.slice(0, maxFrames);

  return limited.map((b, i) => {
    const x0 = Math.max(0, b.x - padding);
    const y0 = Math.max(0, b.y - padding);
    const x1 = Math.min(width, b.x + b.w + padding);
    const y1 = Math.min(height, b.y + b.h + padding);
    return {
      index: i,
      name: `${namePrefix}${String(i).padStart(2, '0')}`,
      x: x0,
      y: y0,
      w: x1 - x0,
      h: y1 - y0,
      pixels: b.pixels,
      included: true,
    };
  });
}

/**
 * Slice a sprite sheet deterministically by uniform grid columns/rows or explicit tile dimensions.
 *
 * @param {number} width - Atlas width in pixels
 * @param {number} height - Atlas height in pixels
 * @param {object} [options]
 * @param {number} [options.cols] - Number of grid columns
 * @param {number} [options.rows] - Number of grid rows
 * @param {number} [options.tileW] - Explicit tile width in pixels (used when cols is omitted)
 * @param {number} [options.tileH] - Explicit tile height in pixels (used when rows is omitted)
 * @param {number} [options.marginX=0] - Horizontal outer margin in pixels
 * @param {number} [options.marginY=0] - Vertical outer margin in pixels
 * @param {number} [options.spacingX=0] - Horizontal gap between cells in pixels
 * @param {number} [options.spacingY=0] - Vertical gap between cells in pixels
 * @param {Uint8Array|Uint8ClampedArray} [options.rgba] - Optional RGBA pixels for transparent cell skipping
 * @param {boolean} [options.skipTransparent=false] - Skip cells with no pixels above alphaThreshold (requires rgba)
 * @param {number} [options.alphaThreshold=0] - Alpha cutoff for skipTransparent
 * @param {string} [options.namePrefix='frame_'] - Frame name prefix
 * @param {number} [options.maxCells=1024] - Maximum sliced frames guard
 * @returns {Array<{index:number,name:string,x:number,y:number,w:number,h:number,row:number,col:number,included:boolean}>}
 */
export function sliceGrid(width, height, options = {}) {
  assertPositiveInt(width, 'width');
  assertPositiveInt(height, 'height');

  const marginX = toNonNegInt(options.marginX ?? options.margin, 0);
  const marginY = toNonNegInt(options.marginY ?? options.margin, 0);
  const spacingX = toNonNegInt(options.spacingX ?? options.spacing, 0);
  const spacingY = toNonNegInt(options.spacingY ?? options.spacing, 0);
  const namePrefix = typeof options.namePrefix === 'string' && options.namePrefix ? options.namePrefix : 'frame_';
  const maxCells = toPosInt(options.maxCells, 1024);
  const skipTransparent = Boolean(options.skipTransparent && options.rgba);
  const alphaThreshold = typeof options.alphaThreshold === 'number' ? options.alphaThreshold : 0;

  const usableW = width - marginX * 2;
  const usableH = height - marginY * 2;
  if (usableW <= 0 || usableH <= 0) return [];

  let cols;
  let rows;
  let tileW;
  let tileH;

  if (options.cols == null && options.tileW != null) {
    tileW = toPosInt(options.tileW, 64);
    cols = Math.max(0, Math.floor((usableW + spacingX) / (tileW + spacingX)));
  } else {
    cols = toPosInt(options.cols, 4);
    tileW = Math.floor((usableW - spacingX * (cols - 1)) / cols);
  }

  if (options.rows == null && options.tileH != null) {
    tileH = toPosInt(options.tileH, 64);
    rows = Math.max(0, Math.floor((usableH + spacingY) / (tileH + spacingY)));
  } else {
    rows = toPosInt(options.rows, 2);
    tileH = Math.floor((usableH - spacingY * (rows - 1)) / rows);
  }

  if (tileW <= 0 || tileH <= 0 || cols <= 0 || rows <= 0) return [];

  const frames = [];
  let idx = 0;

  for (let r = 0; r < rows; r++) {
    const y = marginY + r * (tileH + spacingY);
    if (y + tileH > height) break;
    for (let c = 0; c < cols; c++) {
      const x = marginX + c * (tileW + spacingX);
      if (x + tileW > width) break;

      if (skipTransparent && !hasVisiblePixel(options.rgba, width, height, x, y, tileW, tileH, alphaThreshold)) {
        continue;
      }

      frames.push({
        index: idx,
        name: `${namePrefix}${String(idx).padStart(2, '0')}`,
        x,
        y,
        w: tileW,
        h: tileH,
        row: r,
        col: c,
        included: true,
      });
      idx++;
      if (frames.length >= maxCells) {
        return frames;
      }
    }
  }

  return frames;
}

function normalizeFramesInput(frames) {
  const list = Array.isArray(frames) ? frames : (frames && Array.isArray(frames.frames) ? frames.frames : []);
  return list.filter((f) => f && f.included !== false && Number(f.w) > 0 && Number(f.h) > 0);
}

/**
 * Exact coordinate-compressed union area of clamped rectangles inside [0, width] x [0, height].
 */
function computeRectUnionArea(rects, maxW, maxH) {
  const clamped = [];
  const xsSet = new Set();
  for (const f of rects) {
    const x0 = Math.max(0, Math.min(maxW, Math.floor(Number(f.x) || 0)));
    const y0 = Math.max(0, Math.min(maxH, Math.floor(Number(f.y) || 0)));
    const x1 = Math.max(x0, Math.min(maxW, Math.floor((Number(f.x) || 0) + (Number(f.w) || 0))));
    const y1 = Math.max(y0, Math.min(maxH, Math.floor((Number(f.y) || 0) + (Number(f.h) || 0))));
    if (x1 > x0 && y1 > y0) {
      clamped.push({ x0, y0, x1, y1 });
      xsSet.add(x0);
      xsSet.add(x1);
    }
  }
  if (clamped.length === 0) return 0;

  const xs = Array.from(xsSet).sort((a, b) => a - b);
  let totalArea = 0;

  for (let i = 0; i < xs.length - 1; i++) {
    const stripW = xs[i + 1] - xs[i];
    if (stripW <= 0) continue;
    const intervals = [];
    for (const r of clamped) {
      if (r.x0 <= xs[i] && r.x1 >= xs[i + 1]) {
        intervals.push([r.y0, r.y1]);
      }
    }
    if (intervals.length === 0) continue;
    intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let mergedY = 0;
    let curStart = intervals[0][0];
    let curEnd = intervals[0][1];
    for (let k = 1; k < intervals.length; k++) {
      if (intervals[k][0] <= curEnd) {
        if (intervals[k][1] > curEnd) curEnd = intervals[k][1];
      } else {
        mergedY += curEnd - curStart;
        curStart = intervals[k][0];
        curEnd = intervals[k][1];
      }
    }
    mergedY += curEnd - curStart;
    totalArea += stripW * mergedY;
  }

  return totalArea;
}

/**
 * Audit GPU readiness, Power-of-Two alignment, RGBA8 VRAM footprint, and wasted transparent pixel ratio.
 *
 * When `options.rgba` is supplied, `wastedTransparentRatio` measures exact pixel-level transparency
 * (`alpha <= alphaThreshold`) across the texture. When omitted, it measures the uncovered dead-space
 * ratio outside the active frame bounding rectangles (`1 - coveredPixels / totalPixels`).
 *
 * @param {number} width
 * @param {number} height
 * @param {Array<object>} [frames=[]]
 * @param {object} [options]
 * @param {Uint8Array|Uint8ClampedArray} [options.rgba]
 * @param {number} [options.alphaThreshold=0]
 */
export function auditAtlasGpu(width, height, frames = [], options = {}) {
  assertPositiveInt(width, 'width');
  assertPositiveInt(height, 'height');

  const activeFrames = normalizeFramesInput(frames);
  const totalPixels = width * height;
  const isPotWidth = isPowerOfTwo(width);
  const isPotHeight = isPowerOfTwo(height);
  const isPot = isPotWidth && isPotHeight;
  const nextPotWidth = nextPowerOfTwo(width);
  const nextPotHeight = nextPowerOfTwo(height);

  const vramBytes = totalPixels * 4;
  const vramMipmapBytes = Math.round(vramBytes * 1.333333);
  const nextPotVramBytes = nextPotWidth * nextPotHeight * 4;
  const potPaddingWasteBytes = nextPotVramBytes - vramBytes;
  const potExpansionPct = vramBytes > 0 ? Math.round((potPaddingWasteBytes / vramBytes) * 100) : 0;

  const coveredPixels = computeRectUnionArea(activeFrames, width, height);
  const uncoveredPixels = Math.max(0, totalPixels - coveredPixels);
  const deadSpaceRatio = totalPixels > 0 ? uncoveredPixels / totalPixels : 0;

  let transparentPixels = null;
  let transparentPixelRatio = null;
  if (options && options.rgba && options.rgba.length >= totalPixels * 4) {
    const thresh = typeof options.alphaThreshold === 'number' ? options.alphaThreshold : 0;
    let count = 0;
    for (let p = 0; p < totalPixels; p++) {
      if (options.rgba[p * 4 + 3] <= thresh) {
        count++;
      }
    }
    transparentPixels = count;
    transparentPixelRatio = totalPixels > 0 ? count / totalPixels : 0;
  }

  const wastedTransparentRatio = transparentPixelRatio !== null ? transparentPixelRatio : deadSpaceRatio;

  return {
    width,
    height,
    totalPixels,
    frameCount: activeFrames.length,
    isPotWidth,
    isPotHeight,
    isPowerOfTwo: isPot,
    isPot,
    nextPotWidth,
    nextPotHeight,
    nextPotW: nextPotWidth,
    nextPotH: nextPotHeight,
    vramBytes,
    vramMipmapBytes,
    nextPotVramBytes,
    potPaddingWasteBytes,
    potExpansionPct,
    coveredPixels,
    uncoveredPixels,
    packingEfficiency: totalPixels > 0 ? coveredPixels / totalPixels : 0,
    deadSpaceRatio,
    transparentPixels,
    transparentPixelRatio,
    wastedTransparentRatio,
    wastedTransparentPct: Math.round(wastedTransparentRatio * 1000) / 10,
  };
}

function sanitizeFrameName(name, fallback) {
  const clean = String(name == null ? fallback : name)
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim();
  return clean || fallback;
}

/**
 * Export frames in TexturePacker / Phaser 3 / PixiJS RGBA8888 hash JSON format.
 * Safely prevents prototype-key collisions (e.g. `__proto__`) and duplicate frame names.
 *
 * @param {Array<object>} frames
 * @param {object} [meta]
 * @returns {string} Formatted JSON string
 */
export function exportTexturePackerJson(frames, meta = {}) {
  const active = normalizeFramesInput(frames);
  const framesMap = Object.create(null);
  const usedKeys = new Set();

  for (let i = 0; i < active.length; i++) {
    const f = active[i];
    const base = sanitizeFrameName(f.name, `sprite_${i}`).replace(/\.png$/i, '');
    let key = `${base}.png`;
    if (key === '__proto__.png' || usedKeys.has(key)) {
      key = `${base}_${i}.png`;
      let bump = i;
      while (usedKeys.has(key)) {
        bump++;
        key = `${base}_${bump}.png`;
      }
    }
    usedKeys.add(key);

    const x = Math.max(0, Math.round(Number(f.x) || 0));
    const y = Math.max(0, Math.round(Number(f.y) || 0));
    const w = Math.max(1, Math.round(Number(f.w) || 1));
    const h = Math.max(1, Math.round(Number(f.h) || 1));

    Object.defineProperty(framesMap, key, {
      enumerable: true,
      configurable: true,
      writable: true,
      value: {
        frame: { x, y, w, h },
        rotated: false,
        trimmed: false,
        spriteSourceSize: { x: 0, y: 0, w, h },
        sourceSize: { w, h },
      },
    });
  }

  const width = toPosInt(meta.width ?? meta.w, 1);
  const height = toPosInt(meta.height ?? meta.h, 1);
  const isPot = isPowerOfTwo(width) && isPowerOfTwo(height);
  const vramBytes = width * height * 4;

  const doc = {
    frames: framesMap,
    meta: {
      app: 'sprite-sheet-island-slicer',
      inspected_via: 'https://apps66.com/sprite-sheet-slicer',
      image: sanitizeFrameName(meta.image ?? meta.filename, 'sprite-sheet.png'),
      format: 'RGBA8888',
      size: { w: width, h: height },
      scale: String(meta.scale ?? '1'),
      powerOfTwo: typeof meta.isPot === 'boolean' ? meta.isPot : isPot,
      estimatedVramBytes: typeof meta.vramBytes === 'number' ? meta.vramBytes : vramBytes,
    },
  };

  return JSON.stringify(doc, null, 2);
}

/**
 * Sanitize a token so it is strictly safe as a CSS class identifier fragment.
 */
function sanitizeCssIdentFragment(raw, fallback = 'sprite', allowLeadingDigit = false) {
  let cleaned = String(raw == null ? '' : raw)
    .replace(/\.[^./\\]+$/, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (!cleaned) return fallback;
  if (!allowLeadingDigit && (/^[0-9]/.test(cleaned) || /^-[0-9-]/.test(cleaned))) {
    cleaned = `${fallback}-${cleaned}`;
  }
  return cleaned;
}

/**
 * Safely escape a URL string for placement inside single-quoted CSS `url('...')`
 * using CSS hex escapes so quotes, parens, braces, semicolons, backslashes, or
 * comment delimiters can never break out of the URL token.
 */
function escapeCssUrl(rawUrl) {
  const clean = String(rawUrl == null || rawUrl === '' ? 'sprite-sheet.png' : rawUrl)
    .replace(/[\x00-\x1f\x7f]/g, '');
  return clean.replace(/[\\'"(){};*<>]/g, (ch) => `\\${ch.codePointAt(0).toString(16)} `);
}

/**
 * Export CSS sprite rules with escaped class selectors and CSS url() escaping.
 *
 * @param {Array<object>} frames
 * @param {string} [classPrefix='sprite']
 * @param {object} [options]
 * @param {string} [options.image='sprite-sheet.png']
 * @param {boolean} [options.pixelated=true]
 * @returns {string}
 */
export function exportCssSprites(frames, classPrefix = 'sprite', options = {}) {
  const active = normalizeFramesInput(frames);
  const safePrefix = sanitizeCssIdentFragment(classPrefix, 'sprite');
  const safeUrl = escapeCssUrl(options.image ?? options.filename ?? 'sprite-sheet.png');
  const pixelated = options.pixelated !== false;

  const lines = [
    '/* Generated locally via https://apps66.com/sprite-sheet-slicer */',
    `.${safePrefix} {`,
    '  display: inline-block;',
    `  background-image: url('${safeUrl}');`,
    '  background-repeat: no-repeat;',
  ];
  if (pixelated) {
    lines.push('  image-rendering: pixelated;');
  }
  lines.push('}');

  const usedSelectors = new Set([safePrefix]);
  for (let i = 0; i < active.length; i++) {
    const f = active[i];
    const x = Math.max(0, Math.round(Number(f.x) || 0));
    const y = Math.max(0, Math.round(Number(f.y) || 0));
    const w = Math.max(1, Math.round(Number(f.w) || 1));
    const h = Math.max(1, Math.round(Number(f.h) || 1));

    const suffix = sanitizeCssIdentFragment(f.name, String(i), true);
    let cls = `${safePrefix}-${suffix}`;
    if (usedSelectors.has(cls)) {
      cls = `${safePrefix}-${suffix}-${i}`;
      let bump = i;
      while (usedSelectors.has(cls)) {
        bump++;
        cls = `${safePrefix}-${suffix}-${bump}`;
      }
    }
    usedSelectors.add(cls);

    const posX = x === 0 ? '0' : `-${x}px`;
    const posY = y === 0 ? '0' : `-${y}px`;
    lines.push(`.${cls} { background-position: ${posX} ${posY}; width: ${w}px; height: ${h}px; }`);
  }

  return lines.join('\n');
}

/**
 * Escape a string literal for Godot .tres double-quoted property values.
 */
function escapeGodotString(raw) {
  return String(raw == null ? '' : raw)
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .trim();
}

function sanitizeGodotId(raw, fallback) {
  const clean = String(raw == null ? '' : raw)
    .replace(/[^a-zA-Z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return clean || fallback;
}

/**
 * Export active frames as a Godot 4 SpriteFrames `.tres` resource containing one Texture2D
 * ExtResource and AtlasTexture SubResources for every frame, safely escaped against header
 * or string-literal injection.
 *
 * @param {Array<object>} frames
 * @param {string} [texturePath='res://sprite-sheet.png']
 * @param {object} [options]
 * @param {string} [options.animationName='default']
 * @param {number} [options.fps=8]
 * @param {boolean} [options.loop=true]
 * @returns {string}
 */
export function exportGodotTres(frames, texturePath = 'res://sprite-sheet.png', options = {}) {
  const active = normalizeFramesInput(frames);
  const safePath = escapeGodotString(texturePath || 'res://sprite-sheet.png') || 'res://sprite-sheet.png';
  const safeAnim = escapeGodotString(options.animationName || 'default') || 'default';
  const fps = Math.max(1, Math.min(120, Number(options.fps) || 8));
  const loop = options.loop !== false;
  const loadSteps = active.length + 2;

  const lines = [
    '; Generated locally via https://apps66.com/sprite-sheet-slicer',
    `[gd_resource type="SpriteFrames" load_steps=${loadSteps} format=3]`,
    '',
    `[ext_resource type="Texture2D" path="${safePath}" id="1_atlas"]`,
    '',
  ];

  const subIds = [];
  const usedSubIds = new Set();
  for (let i = 0; i < active.length; i++) {
    const f = active[i];
    const x = Math.max(0, Math.round(Number(f.x) || 0));
    const y = Math.max(0, Math.round(Number(f.y) || 0));
    const w = Math.max(1, Math.round(Number(f.w) || 1));
    const h = Math.max(1, Math.round(Number(f.h) || 1));

    const stem = sanitizeGodotId(f.name, `frame_${i}`);
    let subId = `AtlasTexture_${stem}_${i}`;
    while (usedSubIds.has(subId)) {
      subId = `AtlasTexture_${stem}_${i}_${usedSubIds.size}`;
    }
    usedSubIds.add(subId);
    subIds.push(subId);

    lines.push(`[sub_resource type="AtlasTexture" id="${subId}"]`);
    lines.push('atlas = ExtResource("1_atlas")');
    lines.push(`region = Rect2(${x}, ${y}, ${w}, ${h})`);
    lines.push('');
  }

  lines.push('[resource]');
  lines.push('animations = [{');
  if (subIds.length === 0) {
    lines.push('"frames": [],');
  } else {
    lines.push('"frames": [');
    for (let i = 0; i < subIds.length; i++) {
      const comma = i < subIds.length - 1 ? ',' : '';
      lines.push('{');
      lines.push('"duration": 1.0,');
      lines.push(`"texture": SubResource("${subIds[i]}")`);
      lines.push(`}${comma}`);
    }
    lines.push('],');
  }
  lines.push(`"loop": ${loop ? 'true' : 'false'},`);
  lines.push(`"name": &"${safeAnim}",`);
  lines.push(`"speed": ${fps.toFixed(1)}`);
  lines.push('}]');

  return lines.join('\n');
}

/**
 * Parse TexturePacker Hash/Array, Aseprite, Phaser 3 Multi-Atlas, or Simple Frame Array JSON.
 */
export function parseAtlasJson(jsonText, imgW = 0, imgH = 0) {
  let parsed;
  try {
    parsed = JSON.parse(String(jsonText || '').trim());
  } catch (err) {
    return { ok: false, error: `Invalid JSON syntax: ${err.message}`, frames: [], width: imgW, height: imgH };
  }

  let width = toNonNegInt(imgW, 0);
  let height = toNonNegInt(imgH, 0);
  if ((!width || !height) && parsed && parsed.meta && parsed.meta.size) {
    width = width || toNonNegInt(parsed.meta.size.w ?? parsed.meta.size.width, 0);
    height = height || toNonNegInt(parsed.meta.size.h ?? parsed.meta.size.height, 0);
  }

  const rawEntries = [];
  let format = 'Generic JSON';
  let image = parsed?.meta?.image || 'sprite-sheet.png';

  if (parsed && Array.isArray(parsed.textures)) {
    format = 'Phaser 3 Multi-Atlas';
    if (parsed.textures[0]?.image) image = parsed.textures[0].image;
    if ((!width || !height) && parsed.textures[0]?.size) {
      width = width || toNonNegInt(parsed.textures[0].size.w, 0);
      height = height || toNonNegInt(parsed.textures[0].size.h, 0);
    }
    for (const tex of parsed.textures) {
      if (tex && Array.isArray(tex.frames)) {
        for (const item of tex.frames) {
          const r = item && (item.frame || item);
          if (r) {
            rawEntries.push({
              name: item.filename || item.name || `frame_${rawEntries.length}`,
              x: r.x,
              y: r.y,
              w: r.w ?? r.width,
              h: r.h ?? r.height,
            });
          }
        }
      }
    }
  } else if (parsed && Array.isArray(parsed.frames)) {
    format = 'TexturePacker / Aseprite Array';
    for (let i = 0; i < parsed.frames.length; i++) {
      const fi = parsed.frames[i];
      const fr = fi && (fi.frame || fi);
      if (fr) {
        rawEntries.push({
          name: fi.filename || fi.name || `frame_${i}`,
          x: fr.x,
          y: fr.y,
          w: fr.w ?? fr.width,
          h: fr.h ?? fr.height,
        });
      }
    }
  } else if (parsed && parsed.frames && typeof parsed.frames === 'object') {
    format = 'TexturePacker / Pixi / Aseprite Hash';
    for (const key of Object.keys(parsed.frames)) {
      const entry = parsed.frames[key];
      const rect = entry && (entry.frame || entry);
      if (rect) {
        rawEntries.push({
          name: key,
          x: rect.x,
          y: rect.y,
          w: rect.w ?? rect.width,
          h: rect.h ?? rect.height,
        });
      }
    }
  } else if (Array.isArray(parsed)) {
    format = 'Simple Frame Array';
    for (let a = 0; a < parsed.length; a++) {
      const el = parsed[a];
      if (el) {
        rawEntries.push({
          name: el.name || el.filename || `frame_${a}`,
          x: el.x,
          y: el.y,
          w: el.w ?? el.width,
          h: el.h ?? el.height,
        });
      }
    }
  } else {
    return {
      ok: false,
      error: 'Unrecognized atlas schema. Expected TexturePacker/Aseprite "frames", Phaser 3 "textures", or an array of {x, y, w, h}.',
      frames: [],
      width,
      height,
    };
  }

  const frames = [];
  let inferredW = 0;
  let inferredH = 0;
  for (let n = 0; n < rawEntries.length && frames.length < 4096; n++) {
    const e = rawEntries[n];
    const x = Math.max(0, Math.round(Number(e.x) || 0));
    const y = Math.max(0, Math.round(Number(e.y) || 0));
    let w = Math.round(Number(e.w) || 0);
    let h = Math.round(Number(e.h) || 0);
    if (width > 0 && height > 0) {
      if (x >= width || y >= height) continue;
      w = Math.min(w, width - x);
      h = Math.min(h, height - y);
    }
    if (w <= 0 || h <= 0) continue;
    inferredW = Math.max(inferredW, x + w);
    inferredH = Math.max(inferredH, y + h);
    frames.push({
      index: frames.length,
      name: String(e.name || `frame_${frames.length}`).replace(/\.png$/i, ''),
      x,
      y,
      w,
      h,
      included: true,
    });
  }

  if (frames.length === 0) {
    return { ok: false, error: 'Atlas JSON parsed cleanly, but no valid frames were found.', frames: [], width, height };
  }

  return {
    ok: true,
    format,
    image,
    width: width || inferredW,
    height: height || inferredH,
    inferredSize: !(width && height),
    frames,
  };
}
