import { Forms } from '../Forms.tsx';
import { useWorkspace } from '../hooks/useWorkspace.ts';

export function FormsPage({ mode = 'create' }: { mode?: 'create' | 'edit' }) {
  const { providers, reloadProviders, newChatNonce } = useWorkspace();
  return <Forms providers={providers} reloadProviders={reloadProviders} newChatNonce={newChatNonce} mode={mode} />;
}
