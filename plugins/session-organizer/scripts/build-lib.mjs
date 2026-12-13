/**
 * Shared esbuild invocation for building and checking the Client bundle.
 *
 * `build-client.mjs` writes client.js; `check-client.mjs` writes a temp copy
 * and compares, so a stale committed bundle is caught without rewriting it.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = dirname(dirname(fileURLToPath(import.meta.url)));
const id = 'dsh-session-organizer';
const banner = `window.__ModuleLoader__.load({\n  id: ${JSON.stringify(id)},\n  factory: (require) => {\n    var module = { exports: {} };\n    var exports = module.exports;\n`;
/**
 * The framework installs Client stylesheets from `meta().stylesheets` and can
 * scope them per package. Inline the CSS at build time so the committed bundle
 * carries no separate asset; the path is the source path, as DSH expects.
 */
const stylesheetPath = 'src/client/styles.css';
const stylesheetMeta = `meta: () => ({ stylesheets: { ${JSON.stringify(stylesheetPath)}: { text: () => ${JSON.stringify(readFileSync(join(root, stylesheetPath), 'utf8'))} } } }),`;
const footer = `\n    return module.exports;\n  },\n  ${stylesheetMeta}\n});\n`;
const executable = process.env.ESBUILD ?? 'npx';

/**
 * @param {string} outfile
 * @param {{ logLevel?: string }} [options]
 * @returns {string[]}
 */
export function esbuildArgs(outfile, { logLevel = 'info' } = {}) {
  const args = executable === 'npx' ? ['--yes', 'esbuild@0.25.0'] : [];
  args.push(
    join(root, 'src/client/index.jsx'),
    '--bundle',
    '--format=cjs',
    '--platform=browser',
    '--target=es2022',
    '--jsx=automatic',
    '--loader:.css=text',
    '--external:react',
    '--external:react/jsx-runtime',
    `--banner:js=${banner}`,
    `--footer:js=${footer}`,
    `--outfile=${outfile}`,
    '--legal-comments=none',
    `--log-level=${logLevel}`,
  );
  return args;
}

/**
 * @param {string} outfile
 * @param {{ logLevel?: string }} [options]
 * @returns {import('node:child_process').SpawnSyncReturns<Buffer>}
 */
export function runBuild(outfile, options = {}) {
  return spawnSync(executable, esbuildArgs(outfile, options), { stdio: 'inherit', cwd: root });
}
