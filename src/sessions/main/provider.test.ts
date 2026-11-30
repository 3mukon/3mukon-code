import { existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname } from 'node:path';
import { describe, expect, it } from 'vitest';
import { inProbeFolder, Probes } from './provider';

// A probe's process that ends when it is stopped, or on its own through end, and counts its stops.
function fakeProbe() {
  let markEnded: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => {
    markEnded = resolve;
  });
  const probe = {
    stops: 0,
    hasEnded: false,
    ended,
    stop() {
      probe.stops++;
      // It takes a moment to end, as a process does.
      setTimeout(markEnded, 10);
      return ended;
    },
    end() {
      markEnded();
    },
  };
  void ended.then(() => {
    probe.hasEnded = true;
  });
  return probe;
}

describe('Probes', () => {
  it('stops the probes still running as it closes and resolves once they have ended', async () => {
    const probes = new Probes();
    const running = await probes.start(() => fakeProbe());
    const done = await probes.start(() => fakeProbe());
    done.end();
    await done.ended;
    await probes.close();
    expect(running.stops).toBe(1);
    expect(running.hasEnded).toBe(true);
    // One that ended on its own is left alone.
    expect(done.stops).toBe(0);
  });

  it('waits for a probe still starting as it closes, stops it, and starts none after', async () => {
    const probes = new Probes();
    const probe = fakeProbe();
    let started: (value: typeof probe) => void = () => undefined;
    const starting = probes.start(
      () =>
        new Promise<typeof probe>((resolve) => {
          started = resolve;
        }),
    );
    const closed = probes.close();
    started(probe);
    await expect(starting).rejects.toThrow('closed');
    await closed;
    expect(probe.stops).toBeGreaterThan(0);
    expect(probe.hasEnded).toBe(true);
    let called = false;
    await expect(
      probes.start(() => {
        called = true;
        return fakeProbe();
      }),
    ).rejects.toThrow('closed');
    expect(called).toBe(false);
  });

  it('closes at once when no probe runs, and forgets a probe whose start failed', async () => {
    const probes = new Probes();
    await expect(probes.start(() => Promise.reject(new Error('no binary')))).rejects.toThrow(
      'no binary',
    );
    await probes.close();
  });
});

describe('inProbeFolder', () => {
  it('runs a probe in a folder of its own, made under the prefix and readable by the user alone, and removes it once the probe is done, however it ends', async () => {
    let used = '';
    const listed = await inProbeFolder('probe-test-', (cwd) => {
      used = cwd;
      expect(dirname(cwd)).toBe(tmpdir());
      expect(basename(cwd)).toMatch(/^probe-test-[0-9a-f]{12}$/);
      expect(statSync(cwd).mode & 0o777).toBe(0o700);
      return Promise.resolve('listed');
    });
    expect(listed).toBe('listed');
    expect(existsSync(used)).toBe(false);
    await expect(
      inProbeFolder('probe-test-', (cwd) => {
        used = cwd;
        return Promise.reject(new Error('refused'));
      }),
    ).rejects.toThrow('refused');
    expect(existsSync(used)).toBe(false);
  });
});
