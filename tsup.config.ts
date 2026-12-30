import { chmodSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    cli: 'src/cli/index.ts',
  },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  clean: false,
  splitting: false,
  sourcemap: false,
  dts: false,
  banner: {
    js: '#!/usr/bin/env node',
  },
  removeNodeProtocol: false,
  external: ['@modelcontextprotocol/sdk', 'commander', 'zod'],
  async onSuccess() {
    const cliOut = resolve(process.cwd(), 'dist', 'cli.js');
    if (existsSync(cliOut)) {
      chmodSync(cliOut, 0o755);
    }
  },
});
