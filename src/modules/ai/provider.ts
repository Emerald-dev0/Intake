/**
 * Security: keys never reach the browser. A failed call is never re-sent to another provider
 * or after a timeout.
 */

export const AI_PROVIDER_IDS = ['groq', 'openai'] as const;
export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];

/** Provider HTTP details map to these codes and are never exposed to the browser. */
export const AI_FAILURE_CODES = [
  'model_not_configured',
  'model_timeout',
  'model_unavailable',
  'model_rate_limited',
  'model_provider_error',
  'model_invalid_output',
] as const;
export type AiFailureCode = (typeof AI_FAILURE_CODES)[number];

export function isAiProviderId(value: string): value is AiProviderId {
  return (AI_PROVIDER_IDS as readonly string[]).includes(value);
}

/** The message never quotes a provider payload. */
export class AiProviderError extends Error {
  readonly code: AiFailureCode;
  constructor(code: AiFailureCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'AiProviderError';
  }
}

export interface AiModelRequest {
  schemaName: string;
  schema: object;
  /** Server-owned. Never built from user input. */
  system: string;
  /** Never contains credentials, tokens or a user id. */
  input: unknown;
  maxCompletionTokens?: number;
}

export interface AiProvider {
  readonly id: AiProviderId | 'none';
  readonly model: string;
  generate(request: AiModelRequest): Promise<unknown>;
}

/** Contains no credential. */
export interface AiProviderStatus {
  configured: boolean;
  provider: AiProviderId | null;
  model: string | null;
}

/** Fails on use, not at startup, so non-AI routes still work. */
export function createUnconfiguredProvider(message: string, model = 'none'): AiProvider {
  return {
    id: 'none',
    model,
    async generate(): Promise<unknown> {
      throw new AiProviderError('model_not_configured', message);
    },
  };
}
