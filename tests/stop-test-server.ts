import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';

export async function stopTestServer(server: ChildProcess | undefined, graceMs = 5000) {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const closed = once(server, 'close');
  const timeout = setTimeout(() => server.kill('SIGKILL'), graceMs);
  try {
    server.kill('SIGTERM');
    await closed;
  } finally {
    clearTimeout(timeout);
  }
}
