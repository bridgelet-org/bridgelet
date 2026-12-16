/**
 * Stand-in for the Plausible script, for local development and tests.
 * Records every call so payloads can be inspected without the real provider.
 *
 * Events only reach it after analytics consent is granted (see lib/analytics-consent).
 */
export interface PlausibleCall {
  event: string;
  props: Record<string, unknown>;
}

export interface MockPlausible {
  calls: PlausibleCall[];
  restore: () => void;
}

export function installMockPlausible({ log = false }: { log?: boolean } = {}): MockPlausible {
  const calls: PlausibleCall[] = [];
  const previous = window.plausible;

  window.plausible = (event, options) => {
    const props = options?.props ?? {};
    calls.push({ event, props });
    if (log) console.info('[mock plausible]', event, props);
  };

  return {
    calls,
    restore: () => {
      window.plausible = previous;
    },
  };
}
