import { createChatCompletionsProvider } from './chat-completions.ts';
import type { AiProvider } from './provider.ts';

export const OPENAI_ENDPOINT = 'https://api.openai.com/v1/chat/completions';
export const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';

export interface OpenAiProviderOptions {
  env: NodeJS.ProcessEnv;
  fetchImpl?: (input: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  maxCompletionTokens?: number;
  endpoint?: string;
  sleepImpl?: (ms: number) => Promise<void>;
  maxAttempts?: number;
}

export function readOpenAiModel(env: NodeJS.ProcessEnv): string {
  return env.OPENAI_MODEL?.trim() || DEFAULT_OPENAI_MODEL;
}

export function createOpenAiProvider(options: OpenAiProviderOptions): AiProvider {
  return createChatCompletionsProvider({
    id: 'openai',
    endpoint: options.endpoint ?? OPENAI_ENDPOINT,
    apiKeyEnv: 'OPENAI_API_KEY',
    modelEnv: 'OPENAI_MODEL',
    apiKey: options.env.OPENAI_API_KEY,
    fetchImpl: options.fetchImpl,
    model: readOpenAiModel(options.env),
    timeoutMs: options.timeoutMs,
    maxCompletionTokens: options.maxCompletionTokens,
    sleepImpl: options.sleepImpl,
    maxAttempts: options.maxAttempts,
  });
}
