import type { NextConfig } from "next";
import createNextIntlPlugin from 'next-intl/plugin';
import withPWAInit from '@ducanh2912/next-pwa';
import { withPostHogConfig } from '@posthog/nextjs-config';
import { getAllowedDevOrigins } from './src/lib/nextDevOrigins';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const nextConfig: NextConfig = {
  allowedDevOrigins: getAllowedDevOrigins(),
  // Raise the Next.js proxy body limit for /api/upload (kind=file accepts up to
  // 25 MB attachments). The Notion import route receives only a JSON payload —
  // the ZIP is parsed entirely in the browser and never sent to the server.
  experimental: {
    proxyClientMaxBodySize: '30mb',
  },
  // The MCP reference docs + blog moved off the shared-page system onto the
  // dedicated, SEO-first /wiki and /docs routes. Permanently redirect the old
  // /share/* URLs so external links + indexed pages keep resolving. (redirects
  // run before the intl/auth middleware.)
  async redirects() {
    return [
      { source: '/share/docs/mcp', destination: '/wiki', permanent: true },
      { source: '/share/docs/mcp/:slug*', destination: '/wiki/:slug*', permanent: true },
      { source: '/share/blog', destination: '/docs', permanent: true },
      { source: '/share/blog/:slug*', destination: '/docs/:slug*', permanent: true },
    ];
  },
  // /llms.txt (llmstxt.org) — a plain-markdown site map for LLMs/AI agents.
  // Served by src/app/api/llms/route.ts; rewritten here so the public URL has
  // no /api prefix. Whitelisted (bypasses the intl/auth proxy) in proxy.ts's
  // matcher + auth.config.ts's isPublicAsset, same as robots.txt/sitemap.xml.
  // /wiki/<slug>.md (and /wiki.md) — the same pages as raw markdown, for agents
  // (src/app/api/wiki-md), allowlisted the same two ways.
  async rewrites() {
    return [
      { source: '/llms.txt', destination: '/api/llms' },
      { source: '/wiki/:slug*\\.md', destination: '/api/wiki-md/:slug*' },
      // The web manifest is a per-locale route now (src/lib/pwa/manifest.ts); an install
      // that still points at the old static file gets the same manifest.
      { source: '/manifest.json', destination: '/manifest.webmanifest' },
    ];
  },
  // Baseline security headers (R10). Deliberately conservative — only headers that
  // cannot break the app:
  //  - nosniff: stop MIME sniffing (defence for user-uploaded/proxied content).
  //  - Referrer-Policy: don't leak full URLs (which can carry ids) cross-origin.
  //  - X-Frame-Options + CSP frame-ancestors 'self': block cross-origin framing
  //    (clickjacking). Safe for Tauri (it loads remnus.com as a TOP-LEVEL document,
  //    not in a frame) and for our own YouTube embeds (we are the parent there, so
  //    our header doesn't apply). Cross-origin embedding of /share and marketing is
  //    blocked too — if that's ever wanted, relax per-path.
  // NOT added here on purpose: a full Content-Security-Policy (script-src/… would
  // need to enumerate inline scripts + PostHog/Cloudinary/Stripe and be tested in
  // dev) and HSTS (verify it's served at the domain/Vercel level, and only with
  // includeSubDomains once every subdomain is HTTPS). Both tracked in the R10 report.
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
        ],
      },
    ];
  },
};

const intlConfig = withNextIntl(nextConfig);

// Only apply the PWA wrapper in production so Turbopack runs unobstructed in dev.
// withPWA injects webpack plugins even when `disable: true`, which prevents
// Next.js from selecting Turbopack and causes significantly slower recompilation.
const prodConfig = process.env.NODE_ENV === 'production'
  ? withPWAInit({
      dest: 'public',
      // Never let next-pwa register its own worker: the "/" scope belongs to the reminder
      // push worker (public/remnus-sw.js, registered by src/lib/pwa/push.ts), and a second
      // registration at the same scope would replace it and drop every push.
      register: false,
      cacheOnFrontEndNav: true,
      reloadOnOnline: true,
      workboxOptions: { disableDevLogs: true },
    })(intlConfig)
  : intlConfig;

// PostHog source-map upload: generates hidden browser source maps during the
// production build, uploads them to PostHog Error Tracking (so minified stacks
// like React #310 resolve to real component/file/line), then deletes them so
// they never ship to end users. Vercel builds opt in automatically; any other
// environment must explicitly set POSTHOG_SOURCEMAPS_UPLOAD=true. Credentials
// alone are not sufficient because Next loads .env during local production
// builds, which would otherwise mutate the live PostHog project unexpectedly.
// EU cloud, so the API host is eu.posthog.com (NOT the eu.i.posthog.com INGEST host).
const phApiKey = process.env.POSTHOG_API_KEY;
const phProjectId = process.env.POSTHOG_PROJECT_ID;
const uploadPostHogSourceMaps =
  process.env.VERCEL === '1' || process.env.POSTHOG_SOURCEMAPS_UPLOAD === 'true';

export default process.env.NODE_ENV === 'production' && uploadPostHogSourceMaps && phApiKey && phProjectId
  ? withPostHogConfig(prodConfig, {
      personalApiKey: phApiKey,
      projectId: phProjectId,
      host: 'https://eu.posthog.com',
      sourcemaps: { deleteAfterUpload: true },
    })
  : prodConfig;
