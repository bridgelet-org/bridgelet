'use client';

import { useEffect } from 'react';

const LEGACY_CLAIM_LINKS_KEY = 'bridgelet_claim_links';

export function LegacyClaimLinkCleanup() {
  useEffect(() => {
    try {
      window.localStorage.removeItem(LEGACY_CLAIM_LINKS_KEY);
    } catch {
      // Storage may be unavailable (private mode, blocked cookies): no-op.
    }
  }, []);

  return null;
}
