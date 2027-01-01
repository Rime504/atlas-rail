/**
 * Builds the one file developers install: `.tmp/package/atlasrails.tgz`. Publishes nothing.
 *
 *   pnpm pack:atlasrails
 *
 * The private @atlas-rail/* packages travel inside the tarball (`bundleDependencies`), so installing
 * it needs nothing from this repo. `dist/local.js` is the API's own gate code, bundled from source.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '.tmp', 'package');
const stage = join(out, 'stage');
const BUNDLED = { config: 'config', domain: 'domain', mandate: 'mandate', solana: 'solana', receipt: 'receipt', x402: 'x402-client' };
const readPackage = (dir) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
const writePackage = (dir, pkg) => writeFileSync(join(dir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', shell: process.platform === 'win32' });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

/** Copies what `files` lists, without tests, source maps or build caches. */
function copyFiles(from, to, files) {
  for (const entry of files.filter((f) => !f.startsWith('!'))) {
    cpSync(join(from, entry), join(to, entry), { recursive: true, filter: (path) => !/\.test\.|\.map$|\.tsbuildinfo$/.test(path) });
  }
}

rmSync(out, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
run('pnpm', ['turbo', 'run', 'build', '--filter=atlasrails...'], root);

const source = join(root, 'packages', 'atlasrails');
const pkg = readPackage(source);
copyFiles(source, stage, pkg.files);
cpSync(join(root, 'LICENSE'), join(stage, 'LICENSE'));
cpSync(join(source, 'README.md'), join(stage, 'README.md'));

// Everything the bundled packages need from npm becomes a dependency of atlasrails itself.
const dependencies = {};
for (const [name, dir] of Object.entries(BUNDLED)) {
  const from = join(root, 'packages', dir);
  const to = join(stage, 'node_modules', '@atlas-rail', name);
  const inner = readPackage(from);
  mkdirSync(to, { recursive: true });
  copyFiles(from, to, inner.files);
  for (const [dep, range] of Object.entries(inner.dependencies)) {
    if (range.startsWith('workspace:')) {
      if (!(dep.replace('@atlas-rail/', '') in BUNDLED)) throw new Error(`${dep} is not in the BUNDLED list`);
    } else if ((dependencies[dep] ??= range) !== range) throw new Error(`Two version ranges for ${dep}`);
  }
  const { devDependencies: _dev, scripts: _scripts, ...rest } = inner;
  writePackage(to, { ...rest, dependencies: Object.fromEntries(Object.entries(inner.dependencies).map(([dep, range]) => [dep, range.startsWith('workspace:') ? inner.version : range])) });
}
for (const [dep, range] of Object.entries(pkg.dependencies)) if (!range.startsWith('workspace:')) dependencies[dep] = range;

const bundledNames = Object.keys(BUNDLED).map((name) => `@atlas-rail/${name}`);
await build({
  stdin: {
    contents: `
      export { startLocalServices } from './apps/api/src/local/local-services';
      export { runOfflineDemo } from './apps/api/src/local/offline-demo';
      export { approve, runApprove } from './apps/cli/src/approve';`,
    resolveDir: root,
    loader: 'ts',
  },
  outfile: join(stage, 'dist', 'local.js'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: [...bundledNames, ...Object.keys(dependencies)],
  // The local gate keeps its records in memory; leave Prisma and Postgres out.
  plugins: [{
    name: 'memory-stores-only',
    setup(b) {
      b.onResolve({ filter: /^@atlas-rail\/database$/ }, () => ({ path: 'database', namespace: 'memory' }));
      b.onLoad({ filter: /.*/, namespace: 'memory' }, () => ({
        contents: `
          export { InMemoryVoucherSpendStore, PrismaVoucherSpendStore } from './voucher-spend-store';
          export { InMemoryOwnerApprovalStore, PrismaOwnerApprovalStore } from './owner-approval-store';
          export { generateUlid } from './ulid';
          export const prisma = null;`,
        resolveDir: join(root, 'packages', 'database', 'src'),
        loader: 'ts',
      }));
    },
  }],
});
const local = readFileSync(join(stage, 'dist', 'local.js'), 'utf8');
if (local.includes('require("@prisma')) throw new Error('dist/local.js must not load Prisma');

// The MCP server carries its own copy of the MCP SDK, so installing atlasrails does not pull in the
// SDK's web server dependencies.
await build({
  entryPoints: [join(root, 'apps', 'mcp', 'src', 'index.ts')],
  outfile: join(stage, 'dist', 'mcp.js'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
});

const { devDependencies: _dev, scripts: _scripts, ...published } = pkg;
writePackage(stage, {
  ...published,
  dependencies: Object.fromEntries([...Object.entries(dependencies), ...Object.entries(BUNDLED).map(([name, dir]) => [`@atlas-rail/${name}`, readPackage(join(root, 'packages', dir)).version])].sort(([a], [b]) => (a < b ? -1 : 1))),
  bundleDependencies: bundledNames,
});
const [packed] = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', out], stage));
const tarball = join(out, 'atlasrails.tgz');
renameSync(join(out, packed.filename), tarball);
console.log(`${tarball}\natlasrails ${pkg.version}, ${packed.files.length} files, ${Math.round(packed.size / 1024)} KB`);
