// Inline as an installed app (web build only): the service worker, and
// what the browser offers for installing. Chrome, Edge and Android hand us
// an install prompt; iOS has none (Share → Add to Home Screen), so on an
// iPhone not yet installed we say how.
import { isWeb } from "./backend";

export type InstallOffer = "none" | "prompt" | "ios";

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let deferred: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();

/** Whether Inline runs as an installed app (home screen, own window). */
export function isInstalled(): boolean {
  return matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
}

const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

export function installOffer(): InstallOffer {
  if (!isWeb || isInstalled()) return "none";
  if (deferred) return "prompt";
  return isIos() ? "ios" : "none";
}

export function onInstallOffer(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Shows the browser's install dialog (or, on iOS, how to add it). */
export async function install() {
  if (deferred) {
    const e = deferred;
    deferred = null;
    await e.prompt();
    await e.userChoice.catch(() => undefined);
    listeners.forEach((fn) => fn());
    return;
  }
  if (isIos()) {
    alert("To install Inline: tap the Share button (the square with an arrow) in Safari, then “Add to Home Screen”.");
  }
}

export function setupPwa() {
  if (!isWeb) return;
  if ("serviceWorker" in navigator) {
    // After the page is up: installing caches a few MB.
    addEventListener("load", () => void navigator.serviceWorker.register("./sw.js").catch((err) => console.warn("service worker:", err)));
  }
  addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    listeners.forEach((fn) => fn());
  });
  addEventListener("appinstalled", () => {
    deferred = null;
    listeners.forEach((fn) => fn());
  });
}
