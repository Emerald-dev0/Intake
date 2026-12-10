// There is no queue or cron: this timer only nudges. The database is the queue, and leases stop
// two instances running the same form.

import { randomUUID } from 'node:crypto';
import type { SheetsSyncDeps } from './sync.ts';
import { runSync } from './sync.ts';
import type { SheetSyncRecord, SheetsSyncStore } from './store.ts';
import { DEFAULT_LEASE_MS } from './store.ts';

export interface SheetsWorkerOptions {
  store: SheetsSyncStore;
  deps: SheetsSyncDeps;
  tickMs?: number;
  batchSize?: number;
  concurrency?: number;
  onError?: (label: string) => void;
}

export function createSheetsWorker(options: SheetsWorkerOptions) {
  const tickMs = Math.max(5_000, options.tickMs ?? 20_000);
  const batchSize = Math.max(1, Math.min(20, options.batchSize ?? 5));
  const concurrency = Math.max(1, Math.min(5, options.concurrency ?? 2));
  const report = options.onError ?? (() => undefined);

  let active: Promise<unknown> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;

  async function runOnce(): Promise<{ claimed: number; written: number }> {
    const runId = `run_${randomUUID().replace(/-/g, '')}`;
    const due: SheetSyncRecord[] = await options.store.claimDue(runId, batchSize, DEFAULT_LEASE_MS);
    let written = 0;
    for (let index = 0; index < due.length; index += concurrency) {
      const slice = due.slice(index, index + concurrency);
      const results = await Promise.all(slice.map(sync => runSync(sync, runId, options.deps).catch(() => null)));
      for (const result of results) written += result?.written ?? 0;
    }
    return { claimed: due.length, written };
  }

  function flush(): Promise<unknown> {
    if (stopped) return Promise.resolve();
    if (active) return active;
    active = runOnce()
      .catch(() => { report('Sheet sync tick failed'); })
      .finally(() => { active = null; });
    return active;
  }

  function start(): void {
    if (timer || stopped) return;
    void flush();
    timer = setInterval(() => { void flush(); }, tickMs);
    // A background timer must not keep the process alive on shutdown.
    timer.unref?.();
  }

  async function stop(): Promise<void> {
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
    await active;
  }

  return { start, stop, flush, runOnce };
}
