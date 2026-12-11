import { StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/geist-mono';
import './styles/base.css';
import './styles/marketing.css';
import './styles/shoelace.css';
import './styles/site.css';
import './styles/how-it-works.css';
import './styles/features.css';
import './styles/problem.css';
import './styles/auth.css';
import './styles/site-page.css';
import { BrowserRouter, useRoutes } from 'react-router-dom';
import { routes } from './app/routes.tsx';
function Routes() { return useRoutes(routes); }
import './styles/app.css';
import './styles/workspace.css';
import './styles/drafts.css';
import './styles/edit-forms.css';
import './styles/library.css';
import './styles/admin.css';
import './styles/billing.css';
import './styles/developers.css';
import './styles/hosted-form.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Suspense fallback={null}>
      <BrowserRouter><Routes /></BrowserRouter>
    </Suspense>
  </StrictMode>,
);
