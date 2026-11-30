import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';

const outFile = path.join(os.tmpdir(), `namma_safar_frontend_test_${process.pid}.mjs`);

try {
  await build({
    entryPoints: ['tests/speechAndRoute.test.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: outFile,
  });

  const res = spawnSync(process.execPath, ['--test', outFile], {
    stdio: 'inherit',
  });
  process.exitCode = res.status ?? 1;
} finally {
  fs.rmSync(outFile, { force: true });
}
