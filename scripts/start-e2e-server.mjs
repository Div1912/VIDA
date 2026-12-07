import { rmSync } from 'node:fs';
import { spawn } from 'node:child_process';

for (const suffix of ['', '-wal', '-shm']) {
  rmSync(`.local/vida-e2e.sqlite${suffix}`, { force: true });
}

const child = spawn('npm run start', {
  stdio: 'inherit',
  shell: true,
  env: {
    ...process.env,
    VIDA_DB_PATH: '.local/vida-e2e.sqlite',
    VIDA_LOCAL_RPC_URL: 'http://127.0.0.1:8899',
  },
});

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
