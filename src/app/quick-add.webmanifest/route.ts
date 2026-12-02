import { buildQuickAddManifest, manifestResponse, resolveManifestLocale } from '@/lib/pwa/manifest';

// Quick add's own web manifest: a second home-screen icon that opens `/quick-add`.
// See src/lib/pwa/manifest.ts.
export async function GET(request: Request) {
  const url = new URL(request.url);
  const locale = resolveManifestLocale(url.searchParams.get('locale'), request.headers.get('accept-language'));
  return manifestResponse(await buildQuickAddManifest(locale));
}
