// Builds dist/index.html: bundles src/main.js (with hyparquet) and embeds the Manrope font,
// so the page needs no CDN and works as a single file. Then renders the diagrams.
import { build } from 'esbuild';
import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

const FONT_DIR = 'node_modules/@fontsource-variable/manrope/files';
const FONT_FACES = [
  { file: 'manrope-latin-wght-normal.woff2',
    range: 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD' },
  { file: 'manrope-latin-ext-wght-normal.woff2',
    range: 'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF' },
];
const OUTPUT_DIR = 'dist';
const PWA_DIR = 'src/pwa';
const PWA_FILES = ['manifest.webmanifest', 'sw.js', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png'];

async function fontCss() {
  const faces = await Promise.all(FONT_FACES.map(async ({ file, range }) => {
    const base64 = (await readFile(`${FONT_DIR}/${file}`)).toString('base64');
    return `@font-face { font-family: 'Manrope'; font-style: normal; font-display: swap; font-weight: 200 800;
  src: url(data:font/woff2;base64,${base64}) format('woff2-variations'); unicode-range: ${range}; }`;
  }));
  return faces.join('\n');
}

const bundle = await build({
  entryPoints: ['src/main.js'], bundle: true, format: 'esm', minify: true,
  target: ['es2022'], write: false, legalComments: 'eof',
});
const appJs = bundle.outputFiles[0].text.replaceAll('</script', '<\\/script');
const template = await readFile('src/index.template.html', 'utf8');
const html = template.replace('/*FONT_CSS*/', await fontCss()).replace('/*APP_JS*/', () => appJs);
await mkdir(OUTPUT_DIR, { recursive: true });
await writeFile(`${OUTPUT_DIR}/index.html`, html);
await Promise.all(PWA_FILES.map((file) => copyFile(`${PWA_DIR}/${file}`, `${OUTPUT_DIR}/${file}`)));
console.log(`dist/index.html: ${(html.length / 1024).toFixed(0)} KB`);

if (!process.argv.includes('--no-diagrams')) {
  execFileSync('python3', ['tools/diagrams.py'], { stdio: 'inherit' });
}
