#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {
  auditAtlasGpu,
  exportCssSprites,
  exportGodotTres,
  exportTexturePackerJson,
  parseAtlasJson,
  sliceGrid,
} from '../src/index.js';

function printUsage() {
  console.log([
    'Usage:',
    '  sprite-island-slicer <atlas.json> [--format audit|json|css|godot] [--width W] [--height H] [--prefix sprite] [--texture res://sheet.png] [--image sheet.png] [--out file]',
    '  sprite-island-slicer --grid <cols>x<rows> --width <W> --height <H> [--margin-x N] [--margin-y N] [--spacing-x N] [--spacing-y N] [--format audit|json|css|godot]',
    '',
    'Options:',
    '  --format <type>     Output format: audit (default), json, css, godot',
    '  --grid <C>x<R>      Generate uniform grid slices instead of reading an input JSON file',
    '  --width <px>        Override or supply atlas texture width in pixels',
    '  --height <px>       Override or supply atlas texture height in pixels',
    '  --prefix <name>     CSS class prefix for --format css (default: sprite)',
    '  --texture <path>    Godot res:// texture path for --format godot (default: res://sprite-sheet.png)',
    '  --image <file>      Atlas image filename/URL for JSON or CSS export',
    '  --fps <n>           Animation speed for Godot SpriteFrames .tres (default: 8)',
    '  --json              Output GPU audit telemetry as JSON when --format audit is selected',
    '  --out <path>        Write output to file instead of stdout',
    '  -h, --help          Show this help text',
  ].join('\n'));
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function getArg(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return null;
  return args[idx + 1];
}

const args = process.argv.slice(2);
if (args.length === 0 || args.includes('-h') || args.includes('--help')) {
  printUsage();
  process.exit(0);
}

const format = (getArg(args, '--format') || 'audit').toLowerCase();
const gridSpec = getArg(args, '--grid');
const widthArg = Number(getArg(args, '--width') || 0);
const heightArg = Number(getArg(args, '--height') || 0);
const prefix = getArg(args, '--prefix') || 'sprite';
const texturePath = getArg(args, '--texture') || 'res://sprite-sheet.png';
const imageName = getArg(args, '--image');
const fpsArg = Number(getArg(args, '--fps') || 8);
const outPath = getArg(args, '--out');
const asJson = args.includes('--json');

const valueFlags = new Set(['--format', '--grid', '--width', '--height', '--prefix', '--texture', '--image', '--fps', '--out', '--margin-x', '--margin-y', '--spacing-x', '--spacing-y']);
let inputPath = null;
for (let i = 0; i < args.length; i++) {
  if (valueFlags.has(args[i])) {
    i++;
    continue;
  }
  if (!args[i].startsWith('-')) {
    inputPath = args[i];
    break;
  }
}

let frames = [];
let width = Number.isInteger(widthArg) && widthArg > 0 ? widthArg : 0;
let height = Number.isInteger(heightArg) && heightArg > 0 ? heightArg : 0;
let sourceImage = imageName || 'sprite-sheet.png';

if (gridSpec) {
  const match = /^(\d+)x(\d+)$/i.exec(gridSpec.trim());
  if (!match || !width || !height) {
    console.error('Error: --grid requires <cols>x<rows> along with positive --width and --height.');
    process.exit(2);
  }
  const cols = Number(match[1]);
  const rows = Number(match[2]);
  const marginX = Number(getArg(args, '--margin-x') || 0);
  const marginY = Number(getArg(args, '--margin-y') || 0);
  const spacingX = Number(getArg(args, '--spacing-x') || 0);
  const spacingY = Number(getArg(args, '--spacing-y') || 0);
  frames = sliceGrid(width, height, { cols, rows, marginX, marginY, spacingX, spacingY });
} else if (inputPath) {
  if (!fs.existsSync(inputPath)) {
    console.error(`Error: file not found: ${inputPath}`);
    process.exit(2);
  }
  const rawJson = fs.readFileSync(inputPath, 'utf8');
  const parsed = parseAtlasJson(rawJson, width, height);
  if (!parsed.ok) {
    console.error(`Error parsing atlas JSON (${path.basename(inputPath)}): ${parsed.error}`);
    process.exit(2);
  }
  frames = parsed.frames;
  width = parsed.width || width;
  height = parsed.height || height;
  sourceImage = imageName || parsed.image || 'sprite-sheet.png';
} else {
  printUsage();
  process.exit(2);
}

if (width <= 0 || height <= 0) {
  console.error('Error: could not determine atlas dimensions. Pass --width and --height.');
  process.exit(2);
}

const audit = auditAtlasGpu(width, height, frames);
let outputText = '';

if (format === 'json') {
  outputText = exportTexturePackerJson(frames, {
    width,
    height,
    image: sourceImage,
    isPot: audit.isPot,
    vramBytes: audit.vramBytes,
  });
} else if (format === 'css') {
  outputText = exportCssSprites(frames, prefix, { image: sourceImage, pixelated: true });
} else if (format === 'godot') {
  outputText = exportGodotTres(frames, texturePath, { fps: fpsArg });
} else if (format === 'audit') {
  if (asJson) {
    outputText = JSON.stringify({ audit, framesCount: frames.length }, null, 2);
  } else {
    const potLine = audit.isPot
      ? `PASS (${audit.width}x${audit.height})`
      : `WARN Non-POT (next POT ${audit.nextPotWidth}x${audit.nextPotHeight}, +${audit.potExpansionPct}% GPU padding)`;
    outputText = [
      `Atlas Dimensions : ${audit.width} x ${audit.height} px`,
      `GPU Power-of-Two : ${potLine}`,
      `RGBA8 VRAM       : ${formatBytes(audit.vramBytes)} (~${formatBytes(audit.vramMipmapBytes)} with mipmaps)`,
      `Frames           : ${audit.frameCount}`,
      `Packing / Waste  : ${(audit.packingEfficiency * 100).toFixed(1)}% covered (${audit.wastedTransparentPct.toFixed(1)}% dead space)`,
    ].join('\n');
  }
} else {
  console.error(`Error: unsupported --format "${format}". Use audit, json, css, or godot.`);
  process.exit(2);
}

if (outPath) {
  fs.writeFileSync(outPath, `${outputText}\n`, 'utf8');
  console.log(`Wrote ${format} output to ${outPath}`);
} else {
  console.log(outputText);
}
