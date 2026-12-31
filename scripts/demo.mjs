import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Do not load .env or forward production configuration, credentials, or data paths.
const data = await mkdtemp(join(tmpdir(), 'quitus-demo-'));
const app = fileURLToPath(new URL('../server/app.mjs', import.meta.url));
const env = {
  PATH: process.env.PATH || '',
  ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  DEMO_MODE: '1',
  PAYOUT_MODE: 'simulation',
  HOST: '127.0.0.1',
  PORT: '3000',
  DATA_DIR: data,
};
let child;
let exitCode = 1;
let stopping = false;
const stop = () => {
  if (!stopping && child) {
    stopping = true;
    child.kill('SIGTERM');
  }
};
try {
  child = spawn(process.execPath, [app], { env, stdio: 'inherit' });
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  console.log('Fictional demo only. All demo data is discarded on normal shutdown.');
  exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve(code ?? (stopping && signal ? 0 : 1)));
  });
} catch (error) {
  console.error('Could not start demo:', error.message);
} finally {
  process.off('SIGINT', stop);
  process.off('SIGTERM', stop);
  await rm(data, { recursive: true, force: true });
}
process.exitCode = exitCode;
