import { cookies } from 'next/headers';
import { signIn } from '@/auth';
import { DESKTOP_LOGIN_COOKIE } from '@/lib/authDesktopLogin';
import { getClientActivateRedirectUrl } from '@/lib/clientActivateRedirect';
import { NextRequest } from 'next/server';

// The desktop app's webview navigates here with the token its sign-in poll returned.
// Signs in using the short-lived client-token and redirects to the app.
//
// The token is redeemed only together with the cookie the same webview set when it
// started the sign-in (V2 R10.2) — read from the cookie, never from the URL, so a link
// carrying someone else's token cannot sign this app (or a browser) into their account.
export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get('token');
  const device = request.cookies.get(DESKTOP_LOGIN_COOKIE)?.value ?? '';
  const redirectUrl = await getClientActivateRedirectUrl(request, token, async (token) => {
    await signIn('client-token', { token, device, redirect: false });
  });

  // One sign-in per cookie: cleared whatever the outcome.
  (await cookies()).set(DESKTOP_LOGIN_COOKIE, '', { path: '/api/auth/client-activate', maxAge: 0 });
  return Response.redirect(redirectUrl, 302);
}
