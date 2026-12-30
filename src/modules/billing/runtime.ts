import type { Pool } from 'pg';
import type { CreditService } from '../credits/service.ts';
import type { EmailNotifier } from '../email/notifications.ts';
import { createBachsAdapter, createMemoryPaymentProvider, readBachsConfig, type BachsConfig, type PaymentProvider } from './payment-provider.ts';
import { createBillingService, type BillingService } from './service.ts';
import { createMemoryBillingStore, createPostgresBillingStore, type BillingStore } from './store.ts';

export interface BillingRuntimeOptions {
  pool: Pool | null;
  credits: CreditService;
  notifier?: EmailNotifier;
  env?: NodeJS.ProcessEnv;
  mode?: 'live' | 'test';
}

export interface BillingRuntime {
  config: BachsConfig;
  provider: PaymentProvider;
  store: BillingStore;
  service: BillingService;
}

export function createBillingRuntime(options: BillingRuntimeOptions): BillingRuntime {
  const env = options.env ?? process.env;
  const mode = options.mode ?? 'live';
  const live = mode === 'live' && options.pool !== null;

  const config = readBachsConfig(env);

  // Without Bachs configured the memory provider simulates checkout locally,
  // but it never verifies webhooks, so the webhook route fails closed.
  const provider: PaymentProvider = config.configured
    ? createBachsAdapter(config)
    : createMemoryPaymentProvider();

  const store: BillingStore = live
    ? createPostgresBillingStore(options.pool!)
    : createMemoryBillingStore();

  const service = createBillingService({
    store,
    credits: options.credits,
    paymentProvider: provider,
    onError: (label, error) => {
      console.error(`[billing] ${label}`, error instanceof Error ? error.message : error);
    },
    onBillingEvent: options.notifier
      ? async (_event) => {
        }
      : undefined,
  });

  return { config, provider, store, service };
}
