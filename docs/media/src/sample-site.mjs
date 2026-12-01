// Makes a folder that LocalDock tracks as example.com, with the same changes as the panel's
// "Source control" sample state (3 to push, 2 to pull, 1 changed on both sides), so the status bar
// item can be shot in Orca without a real site or server:
//
//   node docs/media/src/sample-site.mjs <empty folder>
//
// Add the folder to Orca as a project (a Git repo, so it can be activated), switch to it, then
// `orca plugin shot <plugin-key> --status-bar`.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const dir = process.argv[2];
if (!dir) throw new Error('usage: node docs/media/src/sample-site.mjs <empty folder>');
mkdirSync(dir, { recursive: true });
if (readdirSync(dir).some((name) => name !== '.git')) throw new Error(`${dir} isn't empty`);

const theme = 'wp-content/themes/example-child';
const plugins = 'wp-content/plugins';
const sha1 = (text) => createHash('sha1').update(text).digest('hex');
const write = (rel, text) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
};

// What both sides had at the last pull.
const baseline = {
  [`${theme}/style.css`]: '/* Theme Name: Example Child */\n',
  [`${theme}/functions.php`]: '<?php\n',
  [`${theme}/header.php`]: '<?php get_header(); ?>\n',
  [`${plugins}/contact-form-7/readme.txt`]: '=== Contact Form 7 ===\n',
  [`${plugins}/old-plugin/old.php`]: '<?php\n',
};
const files = {};
for (const [rel, text] of Object.entries(baseline)) {
  write(rel, text);
  files[rel] = { hash: sha1(text), size: Buffer.byteLength(text), remoteMtime: 0, localMtimeMs: 0 };
}

// Local edits
write(`${theme}/style.css`, '/* Theme Name: Example Child */\nbody { margin: 0; }\n');
write(`${theme}/functions.php`, '<?php\nadd_theme_support( "title-tag" );\n');
write(`${theme}/templates/hero.php`, '<section class="hero"></section>\n');
write(`${theme}/header.php`, '<?php get_header(); ?>\n<!-- local -->\n');

const now = new Date().toISOString();
write('.localdock/state.json', JSON.stringify({
  version: 1,
  hostId: 'example',
  account: 'exampleco',
  domain: 'example.com',
  docroot: '/home/exampleco/public_html',
  productionUrl: 'https://example.com',
  tablePrefix: 'wp_',
  pulledAt: now,
  files,
}, null, 2));
// Server edits, as the last check found them
write('.localdock/server.json', JSON.stringify({
  checkedAt: now,
  changed: {
    [`${plugins}/contact-form-7/readme.txt`]: sha1('=== Contact Form 7 ===\nStable tag: 6.1\n'),
    [`${plugins}/old-plugin/old.php`]: null,
    [`${theme}/header.php`]: sha1('<?php get_header(); ?>\n<!-- server -->\n'),
  },
}));
console.log(`${dir} is example.com: 3 to push, 2 to pull, 1 on both sides`);
