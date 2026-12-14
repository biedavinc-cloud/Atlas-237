import { useEffect, useState } from 'react';

/**
 * PWA plumbing: service worker registration, "new version" detection and
 * the browser install prompt, exposed as tiny hooks.
 *
 * The service worker (public/sw.js) never caches Supabase or any other
 * cross-origin request — see the rules at the top of that file.
 */

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let waitingWorker: ServiceWorker | null = null;
let installed = typeof window !== 'undefined'
  && (window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e as BeforeInstallPromptEvent;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    installed = true;
    emit();
  });
}

/**
 * A new version is installed: apply it without asking when that cannot lose work —
 * no form field has focus, no dialog is open, and the tab is hidden or idle for 30 s.
 * Otherwise the "New version" toast stays and the next idle moment applies it.
 */
let lastInput = Date.now();
if (typeof window !== 'undefined') {
  for (const ev of ['keydown', 'input', 'pointerdown']) window.addEventListener(ev, () => { lastInput = Date.now(); }, { passive: true, capture: true });
}
function applyIfIdle(force = false) {
  if (!waitingWorker) return;
  const el = document.activeElement as HTMLElement | null;
  const editing = !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
  const dialogOpen = !!document.querySelector('[role="dialog"]');
  // never while a form or dialog is open (unsaved input); a hidden tab skips the 30 s wait
  if (!editing && !dialogOpen && (force || Date.now() - lastInput > 30_000)) waitingWorker.postMessage('SKIP_WAITING');
}
if (typeof window !== 'undefined') window.setInterval(() => applyIfIdle(false), 15_000);

function trackWaiting(reg: ServiceWorkerRegistration) {
  const setWaiting = (w: ServiceWorker | null) => {
    // Only an update (a page already controlled by an older worker) is worth announcing.
    if (w && navigator.serviceWorker.controller) { waitingWorker = w; emit(); }
  };
  if (reg.waiting) setWaiting(reg.waiting);
  reg.addEventListener('updatefound', () => {
    const nw = reg.installing;
    if (!nw) return;
    nw.addEventListener('statechange', () => { if (nw.state === 'installed') setWaiting(nw); });
  });
}

export function registerServiceWorker() {
  if (!import.meta.env.PROD || typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    // updateViaCache 'none': the browser always asks the server for sw.js, never its HTTP cache.
    navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).then((reg) => {
      trackWaiting(reg);
      // Look for a new deploy every 10 minutes while open, and whenever the tab comes back.
      let last = Date.now();
      const check = () => { last = Date.now(); reg.update().catch(() => undefined); };
      window.setInterval(() => { if (document.visibilityState === 'visible') check(); }, 10 * 60 * 1000);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && Date.now() - last > 60 * 1000) check();
        // Hidden tab: switch to the new version silently (unless a form is open).
        if (document.visibilityState === 'hidden') applyIfIdle(true);
      });
    }).catch(() => undefined);
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloading || !waitingWorker) return;
      reloading = true;
      location.reload();
    });
  });
}

function useStore<T>(read: () => T): T {
  const [value, setValue] = useState(read);
  useEffect(() => {
    const l = () => setValue(read());
    listeners.add(l);
    l();
    return () => { listeners.delete(l); };
  }, [read]);
  return value;
}

const readInstall = () => ({ canInstall: Boolean(deferredPrompt) && !installed, installed });
let lastInstall = readInstall();
const readInstallStable = () => {
  const next = readInstall();
  if (next.canInstall !== lastInstall.canInstall || next.installed !== lastInstall.installed) lastInstall = next;
  return lastInstall;
};

/** { canInstall, installed, install() } — install() opens the browser's own install dialog. */
export function useInstallPrompt() {
  const state = useStore(readInstallStable);
  const install = async () => {
    if (!deferredPrompt) return false;
    const prompt = deferredPrompt;
    deferredPrompt = null;
    emit();
    await prompt.prompt();
    const { outcome } = await prompt.userChoice;
    return outcome === 'accepted';
  };
  return { ...state, install };
}

const readUpdate = () => Boolean(waitingWorker);

/** { updateReady, applyUpdate() } — applyUpdate() activates the new version and reloads once. */
export function useUpdateReady() {
  const updateReady = useStore(readUpdate);
  const applyUpdate = () => waitingWorker?.postMessage('SKIP_WAITING');
  return { updateReady, applyUpdate };
}
