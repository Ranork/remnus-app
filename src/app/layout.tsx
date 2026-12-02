import type { Viewport } from 'next';
import { Onest, JetBrains_Mono } from 'next/font/google';
import './globals.css';
import { cookies } from 'next/headers';
import { getLocale } from 'next-intl/server';
import Script from 'next/script';
import DebugConsole from '@/components/providers/DebugConsole';
import AccessibilityWidgetTheme from '@/components/providers/AccessibilityWidgetTheme';
import { WIDGET_EXCLUDE_PATHS } from '@/lib/accessibilityWidget';

const onest = Onest({
  subsets: ['latin'],
  variable: '--font-onest',
});
const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains-mono',
});

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Lets the page reach under the iPhone's notch and home bar so `env(safe-area-inset-*)`
  // is non-zero; the shells pad by it (`.safe-top`, `--mobile-nav-h` in globals.css).
  viewportFit: 'cover',
};

const VALID_THEMES = new Set(['remnus', 'dracula', 'tokyo-night', 'nord', 'catppuccin']);

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const cookieStore = await cookies();
  // Use the locale next-intl actually resolved for this request (cookie →
  // Accept-Language → default), not just the cookie — otherwise <html lang> stays
  // "en" on a first visit even when the content is rendered in the detected locale.
  const locale = await getLocale();
  const editorFontSize = cookieStore.get('remnus_editor_font_size')?.value ?? 'md';
  const defaultPageWidth = cookieStore.get('remnus_default_width')?.value ?? 'narrow';
  const rawTheme = cookieStore.get('remnus_theme')?.value;
  const theme = rawTheme && VALID_THEMES.has(rawTheme) ? rawTheme : undefined;

  // Inline script: runs before first paint — sets data-theme from cookie or system preference.
  // Only needed when no cookie is set yet (first visit).
  const antiFlashScript = !theme ? `(function(){var m=document.cookie.match(/remnus_theme=([^;]+)/);if(m&&m[1]){document.documentElement.dataset.theme=m[1];}else if(window.matchMedia('(prefers-color-scheme:light)').matches){document.documentElement.dataset.theme='catppuccin';}})();` : undefined;

  return (
    <html
      lang={locale}
      className={`${onest.variable} ${jetbrainsMono.variable}`}
      data-editor-size={editorFontSize}
      data-default-width={defaultPageWidth}
      data-theme={theme ?? 'remnus'}
      suppressHydrationWarning
    >
      <head>
        {antiFlashScript && (
          <script dangerouslySetInnerHTML={{ __html: antiFlashScript }} />
        )}
      </head>
      <body className="font-sans bg-neutral-950 text-neutral-50" suppressHydrationWarning>
        <DebugConsole />
        {children}
        <Script
          id="accessibility-preference-widget"
          src="/vendor/accessibility-preference-widget/widget.min.js"
          strategy="afterInteractive"
          data-language={locale}
          data-position="bottom-left"
          data-offset-x="1.25rem"
          data-offset-y="1.25rem"
          data-exclude-paths={WIDGET_EXCLUDE_PATHS}
        />
        <AccessibilityWidgetTheme />
      </body>
    </html>
  );
}
