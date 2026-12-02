import { buildAppManifest, manifestResponse, resolveManifestLocale } from '@/lib/pwa/manifest';

// The app's web manifest, in the page's language (`?locale=`). Fetched cookie-less by the
// browser — see src/lib/pwa/manifest.ts for why it is a route and how it stays public.
export async function GET(request: Request) {
  const url = new URL(request.url);
  const locale = resolveManifestLocale(url.searchParams.get('locale'), request.headers.get('accept-language'));
  return manifestResponse(await buildAppManifest(locale));
}
