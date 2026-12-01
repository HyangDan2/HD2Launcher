const BASE = import.meta.env.BASE_URL;
const CHECK_COOLDOWN_MS = 60_000;

export const CURRENT_APP_VERSION: string =
  typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';

let lastCheckedAt = 0;

export async function checkForLauncherUpdate(force = false): Promise<string | null> {
  if (!force && lastCheckedAt > 0 && Date.now() - lastCheckedAt < CHECK_COOLDOWN_MS) {
    return null;
  }
  lastCheckedAt = Date.now();
  try {
    const res = await fetch(`${BASE}version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as { version?: unknown };
    const remote = typeof data?.version === 'string' ? data.version.trim() : '';
    if (remote && remote !== CURRENT_APP_VERSION) {
      return remote;
    }
  } catch {
    // Ignore transient offline/network errors
  }
  return null;
}

export async function hardReloadLauncher(): Promise<void> {
  try {
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    }
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((reg) => reg.update().catch(() => {})));
    }
  } catch {
    // Continue to reload even if cache cleanup fails
  }
  const url = new URL(window.location.href);
  url.searchParams.set('_v', String(Date.now()));
  window.location.replace(url.toString());
}
