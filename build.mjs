// Packs the game into one HTML file you can double-click: ladakh-drive.html
import * as esbuild from 'esbuild';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const at = (...p) => path.join(root, ...p);
const OUT = 'ladakh-drive.html';
// --web: writes dist/ (JS kept separate for CDN caching) and leaves the offline build alone
const WEB = process.argv.includes('--web');
const allowed = JSON.parse(await readFile(at('free-assets.json'), 'utf8'));

const MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.gif': 'image/gif', '.avif': 'image/avif', '.svg': 'image/svg+xml',
};

// import assets from 'game-assets' => { 'sky.webp': 'data:image/webp;base64,...', ... }
const gameAssets = {
  name: 'game-assets',
  setup(build) {
    build.onResolve({ filter: /^game-assets$/ }, () => ({ path: 'game-assets', namespace: 'game-assets' }));
    build.onLoad({ filter: /.*/, namespace: 'game-assets' }, async () => {
      const dir = at('assets');
      const names = Object.keys(allowed).sort();
      const entries = await readdir(dir, { withFileTypes: true });
      for (const e of entries) {
        if (e.name === '.DS_Store') continue;
        if (!e.isFile() || !names.includes(e.name)) throw new Error(`Unreviewed asset: ${e.name}`);
      }
      const dict = {};
      for (const name of names) {
        if (!entries.some(e => e.isFile() && e.name === name)) throw new Error(`Missing base asset: ${name}`);
        const data = await readFile(path.join(dir, name));
        if (createHash('sha256').update(data).digest('hex') !== allowed[name]) {
          throw new Error(`Asset hash mismatch: ${name}. Check its licence first.`);
        }
        dict[name] = `data:${MIME[path.extname(name).toLowerCase()]};base64,${data.toString('base64')}`;
      }
      return { contents: `export default ${JSON.stringify(dict)};`, loader: 'js' };
    });
  },
};

// Stop inlined content from closing <script>/<style> early or putting the HTML parser into comment state
const safeScript = (code) => code.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '\\x3C!--');
const safeStyle = (css) => css.replace(/<\/(style)/gi, '<\\/$1');
const safeComment = (text) => text.replace(/--/g, '- -');

async function licenses(inputs) {
  // three is always included; other packages are collected from what was actually bundled
  const packages = new Set(['three']);
  for (const input of Object.keys(inputs)) {
    const match = input.match(/.*node_modules\/((?:@[^/]+\/)?[^/]+)\//);
    if (match) packages.add(match[1]);
  }
  const blocks = [];
  for (const name of [...packages].sort()) {
    const dir = at('node_modules', name);
    const file = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'license'].find((f) => existsSync(path.join(dir, f)));
    if (!file) throw new Error(`No licence file found for dependency ${name}`);
    const { version } = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'));
    blocks.push(`${name} ${version}\n\n${(await readFile(path.join(dir, file), 'utf8')).trim()}`);
  }
  return blocks.join('\n\n');
}

const common = { absWorkingDir: root, bundle: true, write: false, minify: true, charset: 'utf8', logLevel: 'warning' };

const js = await esbuild.build({
  ...common,
  entryPoints: ['main.js'],
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  legalComments: 'inline',
  metafile: true,
  outfile: 'bundle.js',
  plugins: [gameAssets],
});

// CSS must not use url() to pull in files from outside the asset list.
const css = await esbuild.build({
  ...common,
  entryPoints: ['style.css'],
  outfile: 'bundle.css',
});

const template = await readFile(at('index.html'), 'utf8');
for (const mark of ['/*BUNDLE*/', '/*STYLE*/']) {
  const count = template.split(mark).length - 1;
  if (count !== 1) throw new Error(`${mark} must appear exactly once in index.html, found ${count}`);
}

const parts = {
  BUNDLE: safeScript(js.outputFiles[0].text),
  STYLE: safeStyle(css.outputFiles[0].text),
};
let page = template;
let jsName;
if (WEB) {
  const tag = '<script>/*BUNDLE*/</script>';
  if (!page.includes(tag)) throw new Error(`Could not find ${tag} in index.html`);
  jsName = `game-${createHash('sha256').update(parts.BUNDLE).digest('hex').slice(0, 16)}.js`;
  page = page.replace(tag, () => `<script src="/assets/${jsName}"></script>`);
}

// One pass with a function as the replacement, so $& or placeholders in the content are not processed again
let html = page.replace(/\/\*(BUNDLE|STYLE)\*\//g, (_, key) => parts[key]);

const notice = `<!--
${safeComment(await readFile(at('LICENSE'), 'utf8'))}
Credits
- sky.webp: "Everestpanoram.jpg" by W. Mason Fuller (public domain), Kloppenheim 06 and Kloofendal 48d Partly Cloudy (Poly Haven, CC0).
- Ground textures: dry_ground_rocks, rocky_trail, gravelly_sand, cliff_side, brown_mud_rocks_01 (Poly Haven, CC0).

Third-party licenses

${safeComment(await licenses(js.metafile.inputs))}
-->`;

const doctype = html.match(/^\uFEFF?\s*<!doctype[^>]*>/i);
html = doctype
  ? `${doctype[0]}\n${notice}${html.slice(doctype[0].length)}`
  : `<!doctype html>\n${notice}\n${html}`;

async function emit(file, content) {
  await writeFile(at(`${file}.tmp`), content);
  await rename(at(`${file}.tmp`), at(file));
  console.log(`Built ${file} (${(Buffer.byteLength(content) / 1048576).toFixed(2)} MB)`);
}

if (WEB) {
  await mkdir(at('dist', 'assets'), { recursive: true });
  // The file name carries a content hash: old versions stay and are never rewritten. Write JS first, then switch index.html
  const file = `dist/assets/${jsName}`;
  if (!existsSync(at(file))) await emit(file, parts.BUNDLE);
  else if ((await readFile(at(file), 'utf8')) !== parts.BUNDLE) throw new Error(`${file} already exists with different content; not overwritten`);
  await emit('dist/index.html', html);
} else {
  await emit(OUT, html);
}
