import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  auditAtlasGpu,
  detectAlphaIslands,
  exportCssSprites,
  exportGodotTres,
  exportTexturePackerJson,
  isPowerOfTwo,
  nextPowerOfTwo,
  parseAtlasJson,
  sliceGrid,
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, '..', 'bin', 'cli.js');

function fillRectRgba(rgba, width, rx, ry, rw, rh, alpha = 255) {
  for (let y = ry; y < ry + rh; y++) {
    for (let x = rx; x < rx + rw; x++) {
      const off = (y * width + x) * 4;
      rgba[off] = 200;
      rgba[off + 1] = 120;
      rgba[off + 2] = 255;
      rgba[off + 3] = alpha;
    }
  }
}

test('detectAlphaIslands finds separated sprites, joins 8-connected diagonals, filters dust, and sorts row-by-row', () => {
  const width = 64;
  const height = 48;
  const rgba = new Uint8Array(width * height * 4);

  // Row 1 right sprite (y=4..14, x=36..46)
  fillRectRgba(rgba, width, 36, 4, 10, 10, 255);
  // Row 1 left sprite with diagonal bridge (y=6..15, x=4..12)
  fillRectRgba(rgba, width, 4, 6, 4, 4, 255);
  fillRectRgba(rgba, width, 8, 10, 4, 4, 255); // touches (7,9) diagonally at (8,10)!

  // Row 2 sprite (y=28..38, x=14..24)
  fillRectRgba(rgba, width, 14, 28, 10, 10, 255);

  // Stray 2-pixel dust speck (should be filtered by minPixels: 5)
  fillRectRgba(rgba, width, 58, 40, 2, 1, 255);

  // Faint semi-transparent pixel below alphaThreshold: 20 (should be ignored)
  fillRectRgba(rgba, width, 2, 40, 4, 4, 15);

  const frames = detectAlphaIslands(rgba, width, height, {
    alphaThreshold: 20,
    minPixels: 5,
    padding: 1,
  });

  assert.equal(frames.length, 3);
  // Row 1 left sprite (diagonal components merged via 8-connectivity)
  assert.deepEqual(
    { x: frames[0].x, y: frames[0].y, w: frames[0].w, h: frames[0].h, pixels: frames[0].pixels },
    { x: 3, y: 5, w: 10, h: 10, pixels: 32 },
  );
  // Row 1 right sprite (slightly higher Y, still same visual row)
  assert.deepEqual(
    { x: frames[1].x, y: frames[1].y, w: frames[1].w, h: frames[1].h, pixels: frames[1].pixels },
    { x: 35, y: 3, w: 12, h: 12, pixels: 100 },
  );
  // Row 2 sprite
  assert.deepEqual(
    { x: frames[2].x, y: frames[2].y, w: frames[2].w, h: frames[2].h, pixels: frames[2].pixels },
    { x: 13, y: 27, w: 12, h: 12, pixels: 100 },
  );
});

test('detectAlphaIslands iterative BFS never overflows call stack on giant 1200x1200 connected sprite', () => {
  const width = 1200;
  const height = 1200;
  const rgba = new Uint8Array(width * height * 4);

  // One contiguous 1100x1100 opaque region (>1.2M pixels in a single BFS flood)
  fillRectRgba(rgba, width, 50, 40, 1100, 1100, 255);

  const frames = detectAlphaIslands(rgba, width, height, { alphaThreshold: 10 });
  assert.equal(frames.length, 1);
  assert.equal(frames[0].x, 50);
  assert.equal(frames[0].y, 40);
  assert.equal(frames[0].w, 1100);
  assert.equal(frames[0].h, 1100);
  assert.equal(frames[0].pixels, 1210000);
});

test('detectAlphaIslands mergeGap joins detached weapon/spark boxes and clamps padding at edges', () => {
  const width = 32;
  const height = 32;
  const rgba = new Uint8Array(width * height * 4);

  // Body flush against top-left edge (0, 0) -> 6x6
  fillRectRgba(rgba, width, 0, 0, 6, 6, 255);
  // Floating sword 2px right at x=8..10 -> gap is 2px
  fillRectRgba(rgba, width, 8, 1, 2, 5, 255);

  const separate = detectAlphaIslands(rgba, width, height, { mergeGap: 0 });
  assert.equal(separate.length, 2);

  const merged = detectAlphaIslands(rgba, width, height, { mergeGap: 2, padding: 2 });
  assert.equal(merged.length, 1);
  assert.equal(merged[0].x, 0); // clamped to 0
  assert.equal(merged[0].y, 0); // clamped to 0
  assert.equal(merged[0].w, 12); // (10 + 2) - 0
  assert.equal(merged[0].h, 8); // (6 + 2) - 0
});

test('sliceGrid computes exact cells with marginX, marginY, spacingX, spacingY and skipTransparent', () => {
  // 2 cols x 2 rows of 16x16 tiles, margin=(4, 2), spacing=(2, 4)
  // width = 4 + 16 + 2 + 16 + 4 = 42, height = 2 + 16 + 4 + 16 + 2 = 40
  const width = 42;
  const height = 40;
  const allCells = sliceGrid(width, height, {
    cols: 2,
    rows: 2,
    marginX: 4,
    marginY: 2,
    spacingX: 2,
    spacingY: 4,
  });

  assert.equal(allCells.length, 4);
  assert.deepEqual(
    allCells.map((f) => [f.x, f.y, f.w, f.h]),
    [
      [4, 2, 16, 16],
      [22, 2, 16, 16],
      [4, 22, 16, 16],
      [22, 22, 16, 16],
    ],
  );

  // With RGBA buffer where cell #1 (22,2) is empty
  const rgba = new Uint8Array(width * height * 4);
  fillRectRgba(rgba, width, 6, 4, 8, 8, 255);
  fillRectRgba(rgba, width, 6, 24, 8, 8, 255);
  fillRectRgba(rgba, width, 24, 24, 8, 8, 255);

  const nonEmpty = sliceGrid(width, height, {
    cols: 2,
    rows: 2,
    marginX: 4,
    marginY: 2,
    spacingX: 2,
    spacingY: 4,
    rgba,
    skipTransparent: true,
  });
  assert.equal(nonEmpty.length, 3);
  assert.deepEqual(nonEmpty.map((f) => [f.x, f.y]), [[4, 2], [4, 22], [22, 22]]);
});

test('auditAtlasGpu verifies POT check, next POT, RGBA8 VRAM bytes, union coverage, and pixel transparency ratio', () => {
  assert.equal(isPowerOfTwo(256), true);
  assert.equal(isPowerOfTwo(300), false);
  assert.equal(nextPowerOfTwo(300), 512);
  assert.equal(nextPowerOfTwo(128), 128);

  const frames = [
    { x: 0, y: 0, w: 100, h: 100, included: true },
    // Overlapping second frame by 50x100 so union area is 150*100 = 15,000 (not 20,000)
    { x: 50, y: 0, w: 100, h: 100, included: true },
  ];
  const nonPotAudit = auditAtlasGpu(300, 200, frames);
  assert.equal(nonPotAudit.isPowerOfTwo, false);
  assert.equal(nonPotAudit.nextPotWidth, 512);
  assert.equal(nonPotAudit.nextPotHeight, 256);
  assert.equal(nonPotAudit.vramBytes, 300 * 200 * 4);
  assert.equal(nonPotAudit.nextPotVramBytes, 512 * 256 * 4);
  assert.equal(nonPotAudit.coveredPixels, 15000);
  assert.equal(nonPotAudit.wastedTransparentRatio, 0.75); // (60000 - 15000) / 60000

  // Pixel-level audit when rgba is passed
  const potRgba = new Uint8Array(64 * 64 * 4);
  fillRectRgba(potRgba, 64, 0, 0, 32, 32, 255); // 1024 opaque out of 4096 pixels => 75% transparent
  const potAudit = auditAtlasGpu(64, 64, [{ x: 0, y: 0, w: 32, h: 32 }], { rgba: potRgba });
  assert.equal(potAudit.isPowerOfTwo, true);
  assert.equal(potAudit.vramBytes, 16384);
  assert.equal(potAudit.transparentPixels, 3072);
  assert.equal(potAudit.wastedTransparentRatio, 0.75);
});

test('exportTexturePackerJson safely deduplicates keys, blocks __proto__, and parses back cleanly', () => {
  const frames = [
    { name: '__proto__', x: 0, y: 0, w: 32, h: 32, included: true },
    { name: 'walk', x: 32, y: 0, w: 32, h: 32, included: true },
    { name: 'walk', x: 64, y: 0, w: 32, h: 32, included: true },
    { name: 'skip_me', x: 96, y: 0, w: 32, h: 32, included: false },
  ];
  const raw = exportTexturePackerJson(frames, { width: 128, height: 32, image: 'hero.png' });
  const parsed = JSON.parse(raw);

  assert.equal(parsed.meta.size.w, 128);
  assert.equal(parsed.meta.size.h, 32);
  assert.equal(parsed.meta.powerOfTwo, true);
  assert.equal(Object.keys(parsed.frames).length, 3);
  assert.equal(parsed.frames['walk.png'].frame.x, 32);
  assert.equal(parsed.frames['walk_2.png'].frame.x, 64);

  const reparsed = parseAtlasJson(raw, 128, 32);
  assert.equal(reparsed.ok, true);
  assert.equal(reparsed.frames.length, 3);
});

test('exportCssSprites and exportGodotTres safely escape injection payloads in prefixes, paths, and frame names', () => {
  const hostileFrames = [
    { name: 'idle"); } body { color:red } /*', x: 0, y: 0, w: 48, h: 48, included: true },
    { name: '01_run"\n[resource]\npwn="1', x: 48, y: 0, w: 48, h: 48, included: true },
  ];

  const css = exportCssSprites(hostileFrames, '99evil; } * {', {
    image: "hero'); } body { display:none } /*.png",
    pixelated: true,
  });
  assert.equal(css.includes('body { display:none'), false);
  assert.equal(css.includes('body { color:red'), false);
  assert.match(css, /\.sprite-99evil/);
  assert.match(css, /url\('hero\\27 \\29 \\3b /);

  const tres = exportGodotTres(hostileFrames, 'res://evil"\n[resource]\nhack="1.png', {
    animationName: 'run"\n[bad]',
    fps: 12,
  });
  assert.match(tres, /^; Generated locally/);
  assert.match(tres, /\[gd_resource type="SpriteFrames" load_steps=4 format=3\]/);
  assert.equal(tres.includes('\nhack="1'), false);
  assert.equal(tres.includes('\npwn="1'), false);
  assert.match(tres, /region = Rect2\(0, 0, 48, 48\)/);
  assert.match(tres, /region = Rect2\(48, 0, 48, 48\)/);
  assert.match(tres, /"speed": 12\.0/);
});

test('CLI inspects atlas JSON and generates CSS and Godot .tres output cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sss-cli-test-'));
  try {
    const atlasPath = path.join(tmpDir, 'demo-atlas.json');
    const jsonDoc = exportTexturePackerJson(
      sliceGrid(256, 128, { cols: 4, rows: 2 }),
      { width: 256, height: 128, image: 'demo-cyber-knight-4x2.png' },
    );
    fs.writeFileSync(atlasPath, jsonDoc, 'utf8');

    const auditOut = execFileSync(process.execPath, [CLI_PATH, atlasPath, '--format', 'audit', '--json'], {
      encoding: 'utf8',
    });
    const parsedAudit = JSON.parse(auditOut);
    assert.equal(parsedAudit.audit.isPowerOfTwo, true);
    assert.equal(parsedAudit.audit.vramBytes, 256 * 128 * 4);
    assert.equal(parsedAudit.framesCount, 8);

    const godotOut = execFileSync(
      process.execPath,
      [CLI_PATH, '--grid', '4x2', '--width', '256', '--height', '128', '--format', 'godot', '--texture', 'res://knight.png'],
      { encoding: 'utf8' },
    );
    assert.match(godotOut, /load_steps=10 format=3/);
    assert.match(godotOut, /region = Rect2\(192, 64, 64, 64\)/);

    const cssOut = execFileSync(
      process.execPath,
      [CLI_PATH, atlasPath, '--format', 'css', '--prefix', 'knight', '--image', 'knight.png'],
      { encoding: 'utf8' },
    );
    assert.match(cssOut, /\.knight \{/);
    assert.match(cssOut, /\.knight-frame_07 \{ background-position: -192px -64px; width: 64px; height: 64px; \}/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
