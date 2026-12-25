import { build } from 'esbuild'
import { copyFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('.', import.meta.url)))
await build({
  entryPoints: { app: 'web/App.jsx' },
  bundle: true,
  minify: true,
  target: 'es2022',
  outdir: 'dist',
  assetNames: '[name]',
  jsx: 'automatic',
  loader: { '.png': 'file' },
  define: { 'process.env.NODE_ENV': '"production"' },
  legalComments: 'eof',
})
await copyFile('web/index.html', 'dist/index.html')
