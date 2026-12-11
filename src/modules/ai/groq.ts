import { createChatCompletionsProvider, type ChatCompletionsOptions } from './chat-completions.ts';
import type { AiProvider } from './provider.ts';

/**
 * gpt-oss-120b is the default because Groq supports strict JSON-schema decoding for it.
 * llama-3.3-70b-versatile only offers JSON object mode.
 */
export const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b';
const REASONING_EFFORTS = ['low', 'medium', 'high'] as const;

export interface GroqProviderOptions {
  env: NodeJS.ProcessEnv;
  fetchImpl?: (input: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  maxCompletionTokens?: number;
  endpoint?: string;
  sleepImpl?: (ms: number) => Promise<void>;
  maxAttempts?: number;
}

export function readGroqModel(env: NodeJS.ProcessEnv): string {
  return env.GROQ_MODEL?.trim() || DEFAULT_GROQ_MODEL;
}

function readReasoningEffort(env: NodeJS.ProcessEnv): string | null {
  const value = env.GROQ_REASONING_EFFORT?.trim().toLowerCase();
  if (!value) return null;
  if (!(REASONING_EFFORTS as readonly string[]).includes(value)) {
    throw new Error('GROQ_REASONING_EFFORT must be low, medium, high, or unset.');
  }
  return value;
}

export function createGroqProvider(options: GroqProviderOptions): AiProvider {
  const effort = readReasoningEffort(options.env);
  const transport: ChatCompletionsOptions = {
    id: 'groq',
    endpoint: options.endpoint ?? GROQ_ENDPOINT,
    apiKeyEnv: 'GROQ_API_KEY',
    modelEnv: 'GROQ_MODEL',
    apiKey: options.env.GROQ_API_KEY,
    fetchImpl: options.fetchImpl,
    model: readGroqModel(options.env),
    timeoutMs: options.timeoutMs,
    maxCompletionTokens: options.maxCompletionTokens,
    sleepImpl: options.sleepImpl,
    maxAttempts: options.maxAttempts,
    // Only sent when set, so an unsupported parameter cannot break the call.
    ...(effort ? { extraBody: { reasoning_effort: effort } } : {}),
  };
  return createChatCompletionsProvider(transport);
}
