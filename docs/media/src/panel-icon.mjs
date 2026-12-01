// The panel's activity bar icon: icon.svg's glyph (two server units, the sync arrows and the dock,
// without the blue tile) redrawn on a 16-unit grid so it stays sharp at the activity bar's 16px,
// as the single filled path Orca takes. Writes it into orca-plugin.json:
//
//   node docs/media/src/panel-icon.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Orca fills with the nonzero rule: solid parts run clockwise, holes counterclockwise.
function rect(x, y, w, h, r) {
  const arc = `A ${r} ${r} 0 0 1`;
  return `M ${x + r} ${y} H ${x + w - r} ${arc} ${x + w} ${y + r} V ${y + h - r} ${arc} ${x + w - r} ${y + h} H ${x + r} ${arc} ${x} ${y + h - r} V ${y + r} ${arc} ${x + r} ${y} Z`;
}

function hole(x, y, w, h) {
  return `M ${x} ${y} V ${y + h} H ${x + w} V ${y} Z`;
}

/** A line with round caps, as a clockwise outline. */
function line([x1, y1], [x2, y2], r = 0.6) {
  const length = Math.hypot(x2 - x1, y2 - y1);
  // The side offset that makes the outline run clockwise on screen (y points down).
  const nx = ((y2 - y1) / length) * r;
  const ny = (-(x2 - x1) / length) * r;
  const p = (x, y) => `${Math.round(x * 1000) / 1000} ${Math.round(y * 1000) / 1000}`;
  const arc = `A ${r} ${r} 0 0 1`;
  return `M ${p(x1 + nx, y1 + ny)} L ${p(x2 + nx, y2 + ny)} ${arc} ${p(x2 - nx, y2 - ny)} L ${p(x1 - nx, y1 - ny)} ${arc} ${p(x1 + nx, y1 + ny)} Z`;
}

const parts = [];
// The live server
for (const y of [1, 5]) {
  parts.push(rect(2, y, 12, 3, 1), hole(4, y + 1, 1, 1), hole(8, y + 1, 4, 1));
}
// Down to this computer
parts.push(line([4.5, 9.6], [4.5, 12.7]), line([2.4, 10.6], [4.5, 12.7]), line([6.6, 10.6], [4.5, 12.7]));
// Up to the server
parts.push(line([11.5, 12.7], [11.5, 9.6]), line([9.4, 11.7], [11.5, 9.6]), line([13.6, 11.7], [11.5, 9.6]));
// The dock
parts.push(rect(1, 14, 14, 1, 0.5));

const icon = { path: parts.join(' '), viewBox: '0 0 16 16', mode: 'fill' };

const manifestPath = fileURLToPath(new URL('../../../orca-plugin.json', import.meta.url));
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
for (const panel of manifest.contributes.panels) panel.icon = icon;
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`${icon.path.length} characters written to orca-plugin.json`);
