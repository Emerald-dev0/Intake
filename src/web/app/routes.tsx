import { lazy } from 'react';
// Auth pages load with the site so opening them never shows a blank wait.
import { AuthPage } from './pages/AuthPage.tsx';
import { VerifyEmailPage } from './pages/VerifyEmailPage.tsx';
import { ResetPasswordPage } from './pages/ResetPasswordPage.tsx';
import { PrivacyPage } from './pages/PrivacyPage.tsx';
import { TermsPage } from './pages/TermsPage.tsx';
import { type RouteObject, Navigate, useParams } from 'react-router-dom';
import { DEFAULT_SITE_URL } from '../../shared/site-url.ts';
import { ProtectedLayout } from './layouts/ProtectedLayout.tsx';
import { WorkspaceLayout } from './layouts/WorkspaceLayout.tsx';
import { MovedToSettings, SettingsIndexPage, SettingsLayout } from './pages/SettingsPage.tsx';

import LandingPage from '../App.tsx';
const OverviewPage = lazy(() => import('./pages/OverviewPage.tsx').then(m => ({ default: m.OverviewPage })));
const ConnectionsPage = lazy(() => import('./pages/ConnectionsPage.tsx').then(m => ({ default: m.ConnectionsPage })));
const FormsPage = lazy(() => import('./pages/FormsPage.tsx').then(m => ({ default: m.FormsPage })));
const LibraryPage = lazy(() => import('./pages/LibraryPage.tsx').then(m => ({ default: m.LibraryPage })));
const AccountPage = lazy(() => import('./pages/AccountPage.tsx').then(m => ({ default: m.AccountPage })));
const PricingPage = lazy(() => import('./pages/PricingPage.tsx').then(m => ({ default: m.PricingPage })));
const VsPage = lazy(() => import('../marketing/MarketingPages.tsx').then(m => ({ default: m.VsPage })));
const TemplatesPage = lazy(() => import('../marketing/MarketingPages.tsx').then(m => ({ default: m.TemplatesPage })));
const GuidesPage = lazy(() => import('../marketing/MarketingPages.tsx').then(m => ({ default: m.GuidesPage })));
const TrustPage = lazy(() => import('../marketing/MarketingPages.tsx').then(m => ({ default: m.TrustPage })));
const ChangelogPage = lazy(() => import('../marketing/Changelog.tsx').then(m => ({ default: m.ChangelogPage })));
const DevelopersPage = lazy(() => import('../marketing/DevelopersPage.tsx').then(m => ({ default: m.DevelopersPage })));
const ReleaseDetailPage = lazy(() => import('../marketing/Changelog.tsx').then(m => ({ default: m.ReleaseDetailPage })));
const BillingPage = lazy(() => import('./pages/BillingPage.tsx').then(m => ({ default: m.BillingPage })));
const DevelopersWorkspacePage = lazy(() => import('./DevelopersConsole.tsx').then(m => ({ default: m.DevelopersWorkspacePage })));
const HostedFormPage = lazy(() => import('../marketing/HostedFormPage.tsx').then(m => ({ default: m.HostedFormPage })));
const DeveloperFormPage = lazy(() => import('./DevelopersConsole.tsx').then(m => ({ default: m.DeveloperFormPage })));
const AdminGate = lazy(() => import('../admin/AdminGate.tsx').then(m => ({ default: m.AdminGate })));
const AdminShell = lazy(() => import('../admin/AdminShell.tsx').then(m => ({ default: m.AdminShell })));
const AdminOverviewPage = lazy(() => import('../admin/AdminPages.tsx').then(m => ({ default: m.AdminOverviewPage })));
const AdminUsersPage = lazy(() => import('../admin/AdminPages.tsx').then(m => ({ default: m.AdminUsersPage })));
const AdminUserDetailPage = lazy(() => import('../admin/AdminPages.tsx').then(m => ({ default: m.AdminUserDetailPage })));
const AdminAiPage = lazy(() => import('../admin/AdminPages.tsx').then(m => ({ default: m.AdminAiPage })));
const AdminCreditsPage = lazy(() => import('../admin/AdminPages.tsx').then(m => ({ default: m.AdminCreditsPage })));
const AdminFormsPage = lazy(() => import('../admin/AdminPages.tsx').then(m => ({ default: m.AdminFormsPage })));
const AdminProvidersPage = lazy(() => import('../admin/AdminPages.tsx').then(m => ({ default: m.AdminProvidersPage })));
const AdminEmailPage = lazy(() => import('../admin/AdminPages.tsx').then(m => ({ default: m.AdminEmailPage })));
const AdminSystemPage = lazy(() => import('../admin/AdminPages.tsx').then(m => ({ default: m.AdminSystemPage })));
const AdminActivityPage = lazy(() => import('../admin/AdminPages.tsx').then(m => ({ default: m.AdminActivityPage })));
const AdminAnalyticsPage = lazy(() => import('../admin/AdminPages.tsx').then(m => ({ default: m.AdminAnalyticsPage })));
const AdminWaitlistPage = lazy(() => import('../admin/AdminWaitlistPage.tsx'));
const AdminReleasesPage = lazy(() => import('../admin/AdminReleasesPage.tsx').then(m => ({ default: m.AdminReleasesPage })));
const AdminReleaseDetailPage = lazy(() => import('../admin/AdminReleasesPage.tsx').then(m => ({ default: m.AdminReleaseDetailPage })));
const AdminReleasePreviewPage = lazy(() => import('../admin/AdminReleasePreviewPage.tsx').then(m => ({ default: m.AdminReleasePreviewPage })));
const AdminMailPage = lazy(() => import('../admin/AdminMailPage.tsx'));
function NotFoundPage() {
  return <main className="workspace-status"><h1>Page not found</h1><a href="/">Back to Intake</a></main>;
}

const CANONICAL_ORIGIN = (() => {
  try {
    return new URL(DEFAULT_SITE_URL).origin;
  } catch {
    return DEFAULT_SITE_URL;
  }
})();

function servedFromOurOwnOrigin(): boolean {
  if (typeof window === 'undefined') return true;
  const origin = window.location?.origin ?? '';
  // A sandboxed document (`srcdoc`, a proxy that re-hosts our HTML) has no usable origin at all.
  if (!origin || origin === 'null') return false;
  return origin === CANONICAL_ORIGIN;
}

// Unknown paths 404 on our own origin. Preview hosts that re-serve this page (proxy paths, sandboxed frames) get the homepage, since their pathname belongs to the tool.
function UnmatchedAddress() {
  return servedFromOurOwnOrigin() ? <NotFoundPage /> : <LandingPage />;
}

function HostedFormRoute({ variant }: { variant: 'page' | 'embed' }) {
  const { projectSlug = '', formSlug = '' } = useParams();
  return <HostedFormPage projectSlug={projectSlug} formSlug={formSlug} variant={variant} />;
}

// Some hosts serve a release from its `index.html` address; send the reader to the permanent one.
function ChangelogDocumentRoute() {
  const { slug = '' } = useParams();
  return <Navigate to={`/changelog/${slug}`} replace />;
}

export const routes: RouteObject[] = [
  { path: '/', element: <LandingPage /> },
  { path: '/pricing', element: <PricingPage /> },
  { path: '/vs', element: <VsPage /> },
  { path: '/templates', element: <TemplatesPage /> },
  { path: '/guides', element: <GuidesPage /> },
  { path: '/trust', element: <TrustPage /> },
  { path: '/changelog', element: <ChangelogPage /> },
  { path: '/developers', element: <DevelopersPage /> },
  { path: '/forms/:projectSlug/:formSlug', element: <HostedFormRoute variant="page" /> },
  { path: '/embed/forms/:projectSlug/:formSlug', element: <HostedFormRoute variant="embed" /> },
  { path: '/changelog/:slug', element: <ReleaseDetailPage /> },
  { path: '/changelog/index.html', element: <Navigate to="/changelog" replace /> },
  { path: '/changelog/:slug/index.html', element: <ChangelogDocumentRoute /> },
  { path: '/privacy', element: <PrivacyPage /> },
  { path: '/terms', element: <TermsPage /> },
  { path: '/auth/sign-in', element: <AuthPage key="sign-in" /> },
  { path: '/auth/sign-up', element: <AuthPage key="sign-up" signUp /> },
  { path: '/auth/verify', element: <VerifyEmailPage /> },
  { path: '/auth/reset-password', element: <ResetPasswordPage /> },
  { path: '/admin', element: <AdminGate />, children: [
    { element: <AdminShell />, children: [
      { index: true, element: <AdminOverviewPage /> },
      { path: 'users', element: <AdminUsersPage /> },
      { path: 'users/:userId', element: <AdminUserDetailPage /> },
      { path: 'ai', element: <AdminAiPage /> },
      { path: 'credits', element: <AdminCreditsPage /> },
      { path: 'forms', element: <AdminFormsPage /> },
      { path: 'providers', element: <AdminProvidersPage /> },
      { path: 'email', element: <AdminEmailPage /> },
      { path: 'mail', element: <AdminMailPage /> },
      { path: 'waitlist', element: <AdminWaitlistPage /> },
      { path: 'releases', element: <AdminReleasesPage /> },
      { path: 'releases/:releaseId', element: <AdminReleaseDetailPage /> },
      { path: 'releases/:releaseId/preview', element: <AdminReleasePreviewPage /> },
      { path: 'system', element: <AdminSystemPage /> },
      { path: 'activity', element: <AdminActivityPage /> },
      { path: 'analytics', element: <AdminAnalyticsPage /> },
      { path: '*', element: <NotFoundPage /> },
    ] },
  ] },
  { path: '/app', element: <ProtectedLayout />, children: [
    { element: <WorkspaceLayout />, children: [
      { index: true, element: <OverviewPage /> },
      { path: 'library', element: <LibraryPage /> },
      { path: 'forms', element: <FormsPage /> },
      { path: 'forms/edit', element: <FormsPage mode="edit" /> },
      { path: 'settings', element: <SettingsLayout />, children: [
        { index: true, element: <SettingsIndexPage /> },
        { path: 'account', element: <AccountPage /> },
        { path: 'billing', element: <BillingPage /> },
        { path: 'connections', element: <ConnectionsPage /> },
      ] },
      { path: 'connections', element: <MovedToSettings section="connections" /> },
      { path: 'account', element: <MovedToSettings section="account" /> },
      { path: 'billing', element: <MovedToSettings section="billing" /> },
      { path: 'developers', element: <DevelopersWorkspacePage /> },
      { path: 'developers/forms/:formId', element: <DeveloperFormPage /> },
      { path: '*', element: <NotFoundPage /> },
    ] },
  ] },
  { path: '*', element: <UnmatchedAddress /> },
];
