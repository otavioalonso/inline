// Small reading preferences that follow the reader across devices: how far
// down the Inbox they had seen at their last visit, and whether cross-lists
// (papers from other categories) are shown. Kept in localStorage; sync.ts
// carries them in settings/prefs.

const SEEN_KEY = "inline:inbox-seen";
const CROSS_KEY = "inline:hide-cross-lists";
const AT_KEY = "inline:prefs-at";

const listeners = new Set<() => void>();

/** Called when a preference changes (here or from another device). */
export function onPrefsChange(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function changed(at = Date.now()) {
  localStorage.setItem(AT_KEY, String(at));
  for (const fn of listeners) fn();
}

/** When the preferences last changed (0: never). */
export function prefsChangedAt(): number {
  return Number(localStorage.getItem(AT_KEY)) || 0;
}

/** Newest first: arXiv ids compare by month, then number ("2612.31355" > "2612.9876"). */
export function compareIds(a: string, b: string): number {
  const [am, an] = a.split(".");
  const [bm, bn] = b.split(".");
  if (!an || !bn) return a.localeCompare(b);
  return Number(am) - Number(bm) || Number(an.replace(/v\d+$/, "")) - Number(bn.replace(/v\d+$/, ""));
}

/** The newest paper the Inbox held at the last visit ("" before the first). */
export function inboxSeen(): string {
  return localStorage.getItem(SEEN_KEY) ?? "";
}

/** Marks the Inbox seen up to `id`; only ever moves forward (so devices agree on the newest). */
export function setInboxSeen(id: string, at = Date.now()) {
  const old = inboxSeen();
  if (old && compareIds(id, old) <= 0) return;
  localStorage.setItem(SEEN_KEY, id);
  changed(at);
}

/** Whether papers cross-listed from other categories are left out of the Inbox and Curated. */
export function hideCrossLists(): boolean {
  return localStorage.getItem(CROSS_KEY) === "1";
}

export function setHideCrossLists(hide: boolean, at = Date.now()) {
  if (hide === hideCrossLists()) return;
  localStorage.setItem(CROSS_KEY, hide ? "1" : "0");
  changed(at);
}

/** What sync stores. */
export interface Prefs {
  inboxSeen: string;
  hideCrossLists: boolean;
  at: number;
}

export function prefs(): Prefs {
  return { inboxSeen: inboxSeen(), hideCrossLists: hideCrossLists(), at: prefsChangedAt() };
}

/** Another device's preferences: the furthest "seen", the latest choice of the rest. */
export function mergePrefs(remote: Partial<Prefs>) {
  if (remote.inboxSeen) setInboxSeen(remote.inboxSeen, Math.max(prefsChangedAt(), remote.at ?? 0));
  if (remote.hideCrossLists !== undefined && (remote.at ?? 0) > prefsChangedAt()) setHideCrossLists(remote.hideCrossLists, remote.at);
}
