# sprite-sheet-island-slicer

Zero-dependency browser and Node.js ESM library + CLI for **sprite sheet alpha-island BFS detection**, **uniform grid slicing**, **GPU Power-of-Two / RGBA8 VRAM auditing**, and safely escaped exports for **TexturePacker / Phaser JSON**, **CSS Sprites**, and **Godot 4 `.tres` (`SpriteFrames` / `AtlasTexture`)**.

- **Live Zero-Upload Browser Tool:** [Apps66 Sprite Sheet Slicer & Texture Atlas Inspector](https://apps66.com/sprite-sheet-slicer) (runs 100% locally in browser memory via HTML5 Canvas with 1-60 FPS animation playback, 1-click 4x2 Cyber-Knight demo sheet, and client-side Store ZIP bundling via `A66ClientZip`; Free includes unlimited inspections + Atlas JSON / CSS / Godot Markdown copy + up to 5 individual PNG downloads without signup; Apps66 Pro unlocks unlimited PNG frames and 1-click `.ZIP` download with `atlas.json`)
- **Full Engineering Reference:** [Sprite Sheet Alpha-Island Slicing, GPU Power-of-Two Audit & VRAM Math in the Browser (2026)](https://apps66.com/blog/sprite-sheet-alpha-island-slicer-vram-audit-2026)

## Key Capabilities

1. **Iterative 8-Connected BFS Alpha-Island Detection (`detectAlphaIslands`):** Uses preallocated `Uint8Array` masks and `Int32Array` queues with zero recursion so massive sprite sheets never overflow the JS call stack. Supports `alphaThreshold`, `minPixels` dust filtering, `mergeGap` for detached hats/weapons, clamped `padding`, and visual row-by-row sorting.
2. **Deterministic Grid Slicing (`sliceGrid`):** Slices by `(cols, rows)` or `(tileW, tileH)` with `marginX`, `marginY`, `spacingX`, `spacingY`, and optional `skipTransparent` checking.
3. **GPU POT & RGBA8 VRAM Audit (`auditAtlasGpu`):** Checks exact Power-of-Two alignment, computes next POT padding expansion, uncompressed `W * H * 4` RGBA8 VRAM (plus `1.333x` mipmap chain estimate), exact rectangle-union packing coverage, and pixel-level or dead-space transparent ratio.
4. **Escaped Engine Exports:**
   - `exportTexturePackerJson(frames, meta)` - RGBA8888 hash JSON for Phaser 3, PixiJS, and TexturePacker (with prototype-key protection and key deduplication).
   - `exportCssSprites(frames, classPrefix, options)` - CSS rules with identifier sanitization and `url(...)` escaping.
   - `exportGodotTres(frames, texturePath, options)` - Valid Godot 4 `SpriteFrames` `.tres` resource with `AtlasTexture` `Rect2(x, y, w, h)` sub-resources and string/header escaping.

## Quick Start (Node 18+ or Browser ESM)

```js
import {
  detectAlphaIslands,
  sliceGrid,
  auditAtlasGpu,
  exportTexturePackerJson,
  exportCssSprites,
  exportGodotTres,
} from 'sprite-sheet-island-slicer';

// 1. Slice an irregular sprite sheet from an RGBA8 pixel buffer
const islands = detectAlphaIslands(rgbaBytes, 512, 256, {
  alphaThreshold: 10,
  padding: 1,
  minPixels: 4,
});

// 2. Or slice a uniform grid with margins and spacing
const gridFrames = sliceGrid(256, 128, {
  cols: 4,
  rows: 2,
  marginX: 0,
  marginY: 0,
  spacingX: 0,
  spacingY: 0,
});

// 3. Audit GPU POT & RGBA8 VRAM
const gpu = auditAtlasGpu(256, 128, gridFrames, { rgba: rgbaBytes });
console.log({
  isPot: gpu.isPowerOfTwo,
  vramBytes: gpu.vramBytes,
  wastedPct: gpu.wastedTransparentPct,
});

// 4. Export safely escaped engine formats
const atlasJson = exportTexturePackerJson(islands, { width: 512, height: 256, image: 'hero.png' });
const css = exportCssSprites(islands, 'hero', { image: 'hero.png', pixelated: true });
const godotTres = exportGodotTres(islands, 'res://sprites/hero.png', { fps: 10 });
```

## CLI Usage

```bash
# Audit an existing TexturePacker, Aseprite, or Phaser 3 atlas JSON
node bin/cli.js atlas.json --format audit

# Export Godot 4 SpriteFrames .tres or CSS sprites from an atlas JSON
node bin/cli.js atlas.json --format godot --texture res://assets/hero.png --out hero.tres
node bin/cli.js atlas.json --format css --prefix hero --image hero.png

# Generate a uniform grid export directly from sheet dimensions
node bin/cli.js --grid 4x2 --width 256 --height 128 --format json
```

## Run Tests

```bash
npm test
```

## Related Browser-Local Tools on Apps66

- [Sprite Sheet Slicer & Texture Atlas Inspector](https://apps66.com/sprite-sheet-slicer) - Browser-local Grid & Auto-Island BFS slicer, 1-60 FPS animation player, POT/VRAM audit, and JSON/CSS/Godot/ZIP export
- [Game Audio Converter & Header Inspector](https://apps66.com/game-audio-converter) - Decode FMOD `.FSB5`, Wwise `.WEM`/`.BNK`, Nintendo `.BFSTM`, and CRIWARE `.HCA` locally
- [PNG to SVG Vectorizer](https://apps66.com/png-to-svg) - Browser-local VTracer WASM vector converter with border-seeded checkerboard cleanup
- [Compare PDF Visual Diff](https://apps66.com/compare-pdf) - Zero-upload PDF.js visual redline comparator in ~7 MB RAM
- [Amazon Flat File Checker](https://apps66.com/amazon-flat-file-checker) - 100% browser-local Seller Central XLSX/XLSM/TSV/CSV validator

## License

MIT
