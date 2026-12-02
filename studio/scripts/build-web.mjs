import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const assetsDir = path.join(distDir, 'assets');

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(assetsDir, { recursive: true });

const stamp = Date.now().toString(36);
const result = await esbuild.build({
  entryPoints: [path.join(rootDir, 'src', 'main.tsx')],
  bundle: true,
  minify: true,
  sourcemap: false,
  format: 'esm',
  target: ['es2020', 'chrome114'],
  jsx: 'automatic',
  outfile: path.join(assetsDir, `index-${stamp}.js`),
  loader: {
    '.svg': 'dataurl',
    '.png': 'dataurl',
    '.jpg': 'dataurl',
    '.woff2': 'dataurl',
  },
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  metafile: true,
});

const jsFile = `assets/index-${stamp}.js`;
const cssFile = fs.existsSync(path.join(assetsDir, `index-${stamp}.css`))
  ? `assets/index-${stamp}.css`
  : '';

const html = `<!doctype html>
<html lang="vi">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>N3ON Studio — Creator Workspace</title>
    <script type="module" crossorigin src="./${jsFile}"></script>
    ${cssFile ? `<link rel="stylesheet" crossorigin href="./${cssFile}">` : ''}
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;

fs.writeFileSync(path.join(distDir, 'index.html'), html, 'utf8');
const outputs = Object.entries(result.metafile.outputs).map(
  ([k, v]) => `  ${path.relative(rootDir, k)} (${(v.bytes / 1024).toFixed(1)} KB)`
);
console.log('[N3ON build-web] Built production bundle with esbuild:\n' + outputs.join('\n'));
