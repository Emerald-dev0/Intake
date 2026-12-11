import { createGroqProvider, readGroqModel } from './groq.ts';
import { createOpenAiProvider, readOpenAiModel } from './openai.ts';
import { createUnconfiguredProvider, isAiProviderId, type AiProvider, type AiProviderStatus } from './provider.ts';

/**
 * Order matters. An explicit AI_PROVIDER without its key fails at startup, and a failed call is
 * never sent to another vendor.
 */
export interface AiProviderOptions {
  env: NodeJS.ProcessEnv;
  fetchImpl?: (input: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  maxCompletionTokens?: number;
  groqEndpoint?: string;
  openAiEndpoint?: string;
}

const NOT_CONFIGURED_MESSAGE = 'Live interpretation is not configured on this Intake server (GROQ_API_KEY is missing). No changes were made.';

export function readMaxCompletionTokens(env: NodeJS.ProcessEnv): number | undefined {
  const raw = env.AI_MAX_COMPLETION_TOKENS?.trim();
  if (!raw) return undefined;
  if (!/^\d+$/.test(raw)) throw new Error('AI_MAX_COMPLETION_TOKENS must be an integer between 256 and 32768.');
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 256 || value > 32_768) throw new Error('AI_MAX_COMPLETION_TOKENS must be an integer between 256 and 32768.');
  return value;
}

export function resolveAiProvider(options: AiProviderOptions): AiProvider {
  const env = options.env;
  const maxCompletionTokens = options.maxCompletionTokens ?? readMaxCompletionTokens(env);
  const common = { env, fetchImpl: options.fetchImpl, timeoutMs: options.timeoutMs, maxCompletionTokens };
  const explicit = env.AI_PROVIDER?.trim().toLowerCase();
  if (explicit) {
    if (!isAiProviderId(explicit)) throw new Error('AI_PROVIDER must be groq or openai.');
    if (explicit === 'groq') {
      if (!env.GROQ_API_KEY?.trim()) throw new Error('AI_PROVIDER=groq requires GROQ_API_KEY.');
      return createGroqProvider({ ...common, endpoint: options.groqEndpoint });
    }
    if (!env.OPENAI_API_KEY?.trim()) throw new Error('AI_PROVIDER=openai requires OPENAI_API_KEY.');
    return createOpenAiProvider({ ...common, endpoint: options.openAiEndpoint });
  }
  if (env.GROQ_API_KEY?.trim()) return createGroqProvider({ ...common, endpoint: options.groqEndpoint });
  if (env.OPENAI_API_KEY?.trim()) return createOpenAiProvider({ ...common, endpoint: options.openAiEndpoint });
  return createUnconfiguredProvider(NOT_CONFIGURED_MESSAGE);
}

/** Safe for logs: no key, endpoint credentials or prompt. */
export function describeAiProvider(provider: AiProvider): AiProviderStatus {
  return provider.id === 'none'
    ? { configured: false, provider: null, model: null }
    : { configured: true, provider: provider.id, model: provider.model };
}

export function aiProviderLabel(env: NodeJS.ProcessEnv): string {
  const provider = resolveAiProvider({ env });
  if (provider.id === 'none') return 'not configured (no GROQ_API_KEY or OPENAI_API_KEY)';
  if (provider.id === 'groq') return `groq/${readGroqModel(env)}`;
  return `openai/${readOpenAiModel(env)}`;
}
