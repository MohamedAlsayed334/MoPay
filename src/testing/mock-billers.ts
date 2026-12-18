import { spawn } from 'node:child_process';
import net, { AddressInfo } from 'node:net';
import path from 'node:path';

export interface RunningMockBillers {
  baseUrl: string;
  stop(): Promise<void>;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = (probe.address() as AddressInfo).port;
      probe.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl: string): Promise<void> {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('Mock billers did not start');
}

/**
 * Starts mocks/server.js on a free port with zero AquaCo latency.
 * TopUpNet callbacks default to 100ms so a pay response can return first;
 * tests that must not receive a callback pass a larger delay.
 */
export async function startMockBillers(
  options: { topupnetCallbackDelayMs?: number } = {},
): Promise<RunningMockBillers> {
  const port = await getFreePort();
  const script = path.resolve(__dirname, '../../mocks/server.js');
  const child = spawn(process.execPath, [script], {
    env: {
      ...process.env,
      PORT: String(port),
      AQUACO_DELAY_MS: '0',
      TOPUPNET_CALLBACK_DELAY_MS: String(options.topupnetCallbackDelayMs ?? 100),
    },
    stdio: 'ignore',
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(baseUrl);
  } catch (err) {
    child.kill();
    throw err;
  }
  return {
    baseUrl,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      await new Promise<void>((resolve) => {
        child.once('exit', () => resolve());
        child.kill();
      });
    },
  };
}
