import { useOutletContext } from 'react-router-dom';
import type { User } from '../../lib/api.ts';
import type { PublicCreditCostGuide, PublicCredits } from '../../../shared/credits.ts';
import type { ProviderLoad } from '../Connections.tsx';

export type CreditLoad =
  | { status: 'loading' | 'error'; credits: null; costGuide: null }
  | { status: 'ready'; credits: PublicCredits; costGuide: PublicCreditCostGuide | null };

export type WorkspaceOutlet = {
  user: User;
  providers: ProviderLoad;
  reloadProviders: () => void;
  credits: CreditLoad;
  reloadCredits: () => void;
  noteCredits: (value: unknown) => void;
  newChatNonce: number;
};
export function useWorkspace(): WorkspaceOutlet {
  return useOutletContext<WorkspaceOutlet>();
}
