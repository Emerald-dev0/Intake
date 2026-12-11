import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { DEFAULT_SITE_URL, isNonPublicHost, normalizeSiteUrl } from './src/shared/site-url.ts';
import { escapeHtml } from './src/shared/release-notes.ts';

function siteMeta(siteUrl: string, googleVerification: string): Plugin {
  const verification = googleVerification
    ? `<meta name="google-site-verification" content="${escapeHtml(googleVerification)}" />\n  </head>`
    : '</head>';
  return {
    name: 'intake-site-meta',
    transformIndexHtml: html => html.replaceAll('%SITE_URL%', siteUrl).replace('</head>', verification),
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  const siteUrl = normalizeSiteUrl(env.VITE_SITE_URL, DEFAULT_SITE_URL, {
    source: 'VITE_SITE_URL',
    hint: 'Set it in the Vercel project environment, or unset it to use the default.',
  });
  if (env.VITE_SITE_URL?.trim() && isNonPublicHost(siteUrl)) {
    console.warn(`[intake] VITE_SITE_URL points at a non-public host (${new URL(siteUrl).hostname}). Only use that for a local test build.`);
  }
  const proxy = { '^/api(?:/|$)': { target: env.API_PROXY_TARGET || 'http://127.0.0.1:3001' } };

  return {
    plugins: [react(), siteMeta(siteUrl, env.VITE_GOOGLE_VERIFICATION?.trim() ?? '')],
    server: { host: '0.0.0.0', port: 5173, allowedHosts: true, proxy },
    preview: { host: '0.0.0.0', port: 4173, allowedHosts: true, proxy },
  };
});
