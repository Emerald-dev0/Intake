import { Connections } from '../Connections.tsx';
import { useWorkspace } from '../hooks/useWorkspace.ts';

export function ConnectionsPage() {
  const { providers, reloadProviders } = useWorkspace();
  return <Connections load={providers} reload={reloadProviders} />;
}
