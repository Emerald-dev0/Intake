import { providerDefinition } from '../../providers/registry.ts';
import { createPendingProvider, type FormsProviders } from '../provider.ts';
import { createGoogleFormsProvider, type GoogleFormsProviderDeps } from './google/adapter.ts';
import { createTypeformProvider, type TypeformProviderDeps } from './typeform/adapter.ts';

// Microsoft publishes no supported Forms API, so its slot refuses and makes no request.
export function createFormsProviders(options: { env: NodeJS.ProcessEnv; google?: GoogleFormsProviderDeps; typeform?: TypeformProviderDeps }): FormsProviders {
  const microsoft = providerDefinition('microsoft', options.env);
  return {
    google: createGoogleFormsProvider(options.google),
    microsoft: createPendingProvider(
      'microsoft',
      `Microsoft Forms creation is not available yet. ${microsoft.formsNote}`,
      'Microsoft Forms editing is not available. Microsoft does not publish a supported Forms update API; Intake does not call undocumented endpoints.',
    ),
    typeform: createTypeformProvider(options.typeform),
  };
}
