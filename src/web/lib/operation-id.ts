// One key per logical operation, so a retried submission is never charged twice.

export function newOperationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // Fallback without Web Crypto: still at least 8 characters of the accepted alphabet.
  const random = Math.random().toString(36).slice(2) + Date.now().toString(36);
  return `op-${random}`;
}

export interface OperationTracker {
  id(signature: string): string;
  settle(): void;
}

export function createOperationTracker(): OperationTracker {
  let current: { signature: string; id: string } | null = null;
  return {
    id(signature: string): string {
      if (!current || current.signature !== signature) current = { signature, id: newOperationId() };
      return current.id;
    },
    settle(): void {
      current = null;
    },
  };
}
