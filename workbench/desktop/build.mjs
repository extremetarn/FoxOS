import { build } from 'esbuild'
import { zipSync, unzipSync } from 'fflate'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, copyFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'

if (process.platform !== 'win32' || process.arch !== 'x64')
  throw Error('Build FoxOS on Windows x64 with Node x64.')
process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const output = resolve(process.env.FOXOS_DESKTOP_OUTPUT || '../output/desktop')
const target = join(output, 'FoxOS')
const files = new Set()
const dest = (path) => {
  const name = join(target, path)
  mkdirSync(dirname(name), { recursive: true })
  files.add(path)
  return name
}
const copy = (src, path) => copyFileSync(src, dest(path))
const put = (path, content) => writeFileSync(dest(path), content)
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const licenses = new Set()
for (const entry of ['desktop', 'mcp']) {
  const info = await build({
    entryPoints: ['src/' + entry + '.ts'],
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    banner: {
      js: "import {createRequire as __foxRequire} from 'node:module';const require=__foxRequire(import.meta.url);",
    },
    outfile: dest('app/' + entry + '.mjs'),
    legalComments: 'eof',
    metafile: true,
  })
  for (const file of Object.keys(info.metafile.inputs)) {
    const root = file.match(/^(.+?node_modules\/(?:@[^/]+\/)?[^/]+|node_modules\/(?:@[^/]+\/)?[^/]+)\//)
    if (root) licenses.add(root[1])
  }
}
const nodePath = dest('runtime/node.exe')
if (!existsSync(nodePath) || sha(readFileSync(nodePath)) !== sha(readFileSync(process.execPath)))
  copyFileSync(process.execPath, nodePath)
copy(join(dirname(process.execPath), 'LICENSE'), 'licenses/Node.txt')
for (const file of ['SKILL.md', 'agents/openai.yaml', 'references/tools.md'])
  copy('skills/foxos/' + file, 'skills/foxos/' + file)
if (process.argv.includes('--backend-only')) process.exit(0)

// Pin the SDK and use a local NuGet cache when available. No download during desktop startup.
const version = '1.0.2792.45'
const filename = 'microsoft.web.webview2.' + version + '.nupkg'
const cached = join(
  process.env.NUGET_PACKAGES || join(homedir(), '.nuget', 'packages'),
  'microsoft.web.webview2',
  version,
  filename,
)
const path = existsSync(cached) ? cached : resolve('.local', filename)
let bytes
if (existsSync(path)) bytes = readFileSync(path)
else {
  const res = await fetch(
    'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/' + version + '/' + filename,
  )
  if (!res.ok) throw Error('Cannot download WebView2 SDK: ' + res.status)
  bytes = Buffer.from(await res.arrayBuffer())
}
if (sha(bytes) !== '02ffd77440c09b5ff60f5f06defdc3fb07fb5630077c7cf6115bf6be793f91e3')
  throw Error('WebView2 SDK checksum mismatch')
if (!existsSync(path)) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, bytes)
}
const sdk = unzipSync(bytes, {
  filter: ({ name }) =>
    name === 'LICENSE.txt' ||
    name === 'NOTICE.txt' ||
    name.startsWith('lib/net462/') ||
    name === 'runtimes/win-x64/native/WebView2Loader.dll',
})
for (const lib of ['Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll'])
  put(lib, sdk['lib/net462/' + lib])
put('WebView2Loader.dll', sdk['runtimes/win-x64/native/WebView2Loader.dll'])
for (const name of ['LICENSE.txt', 'NOTICE.txt']) put('licenses/WebView2-' + name, sdk[name])
await import('../build.mjs')
for (const name of ['app.js', 'app.css', 'storage.png']) copy('dist/' + name, 'ui/' + name)
const csp =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-src 'none'"
put(
  'ui/index.html',
  readFileSync('dist/index.html', 'utf8').replace(
    '<head>',
    '<head>\n    <meta http-equiv="Content-Security-Policy" content="' + csp + '" />',
  ),
)
copy('../LICENSE', 'LICENSE')
for (const pkg of ['react', 'react-dom', 'scheduler', '@phosphor-icons/react', 'fflate'])
  licenses.add('node_modules/' + pkg)
const notices = []
for (const pkg of [...licenses].sort()) {
  const meta = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'))
  const names = readdirSync(pkg).filter((n) => /^(licen[cs]e|notice)([-.].*)?$/i.test(n))
  notices.push(
    meta.name + ' ' + meta.version + ' · ' + meta.license,
    ...names.map((n) => readFileSync(join(pkg, n), 'utf8')),
  )
  if (!names.length) console.warn('No separate license file: ' + meta.name)
}
put('licenses/dependencies.txt', notices.join('\n\n'))
copy('desktop/README.md', 'README.md')
const compiler = join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
execFileSync(
  compiler,
  [
    '/nologo',
    '/target:winexe',
    '/codepage:65001',
    '/platform:x64',
    '/optimize+',
    '/warnaserror+',
    '/out:' + dest('FoxOS.exe'),
    '/win32icon:' + resolve('desktop/FoxOS.ico'),
    '/win32manifest:' + resolve('desktop/FoxOS.manifest'),
    '/reference:System.Windows.Forms.dll',
    '/reference:System.Drawing.dll',
    '/reference:' + join(target, 'Microsoft.Web.WebView2.Core.dll'),
    '/reference:' + join(target, 'Microsoft.Web.WebView2.WinForms.dll'),
    resolve('desktop/FoxOS.cs'),
  ],
  { stdio: 'inherit', windowsHide: true },
)
// Allowlist the release files, never archive a user directory or a build cache.
const archive = {}
for (const file of files) archive['FoxOS/' + file] = readFileSync(join(target, file))
const packed = zipSync(archive, { level: 6 })
const name = 'FoxOS-Windows-x64.zip'
writeFileSync(join(output, name), packed)
writeFileSync(join(output, name + '.sha256'), sha(packed) + '  ' + name + '\n')
console.log(name, files.size + ' files', packed.length + ' bytes', sha(packed))
