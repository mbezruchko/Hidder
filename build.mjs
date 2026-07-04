import esbuild from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';

const watch = process.argv.includes('--watch');

// Start from a clean dist so files deleted from src/public (e.g. a removed
// icon) don't linger in the packaged extension.
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });
cpSync('public/manifest.json', 'dist/manifest.json');
cpSync('public/icons', 'dist/icons', { recursive: true });

const options = {
  bundle: true,
  format: 'iife',
  target: 'chrome120',
  outdir: 'dist',
  entryPoints: {
    background: 'src/background/index.ts',
    tracker: 'src/tracker/index.ts',
    interceptor: 'src/interceptor/index.ts',
    maskWorker: 'src/interceptor/maskWorker.ts',
    panel: 'src/panel/index.ts',
  },
  logLevel: 'info',
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
} else {
  await esbuild.build(options);
}
