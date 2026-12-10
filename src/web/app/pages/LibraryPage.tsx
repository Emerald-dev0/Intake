import { useNavigate } from 'react-router-dom';
import { FormLibrary } from '../FormLibrary.tsx';
import { useWorkspace } from '../hooks/useWorkspace.ts';

export function LibraryPage() {
  const { providers, reloadProviders } = useWorkspace();
  const navigate = useNavigate();

  return (
    <FormLibrary
      providers={providers}
      reloadProviders={reloadProviders}
      onSelectMode={(mode, formRecordId) => {
        navigate(mode === 'edit' ? '/app/forms/edit' : '/app/forms', { state: { initialRecordId: formRecordId } });
      }}
    />
  );
}
