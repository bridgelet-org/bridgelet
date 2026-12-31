import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import { DevToolbar } from '@/components/dev-toolbar';
import { MockProvider } from '@/components/mock-provider';
import { ThemeProvider } from '@/components/theme-provider';
import { PlausibleScript } from '@/components/plausible-script';
import { LegacyClaimLinkCleanup } from '@/components/legacy-claim-link-cleanup';

export const metadata: Metadata = {
  title: 'Bridgelet Payments',
  description: 'Reference UI for sending and claiming crypto payments.',
  icons: { icon: '/logo-icon.svg' },
};

type RootLayoutProps = {
  children: ReactNode;
};

export default function RootLayout({ children }: RootLayoutProps) {
  const isDev = process.env.NODE_ENV === 'development';

  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Static initializer avoids inline script execution under script-src 'self'
            while preventing a flash of unstyled content (FOUC). */}
        {/* eslint-disable-next-line @next/next/no-sync-scripts */}
        <script src="/theme-init.js" />
      </head>
      <body>
        <ThemeProvider>
          <LegacyClaimLinkCleanup />
          {children}
          {isDev && <DevToolbar />}
          {isDev && <MockProvider />}
          {/* Plausible loader: kept inside RootLayout so the loader is present
              on every route; the underlying script tag is stripped server-side
              on claim routes, where third-party scripts are forbidden by the
              security model (T-16, token-in-Referer). */}
          <PlausibleScript />
        </ThemeProvider>
      </body>
    </html>
  );
}