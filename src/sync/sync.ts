// Sync between devices through Firebase (Firestore), straight from the
// page: no server code, and no accounts. The first device makes a random
// sync key; others join by scanning a QR code (or opening a link) holding
// that key and the Firebase project's config. Each device signs in
// anonymously, which Firestore's rules require, and the data lives under
// the key: whoever has the link has the library, as with a password.
//
// Off until a Firebase project is configured (at build time, or pasted into
// the Sync tab, or brought by a pairing link); the SDK is only loaded then.
//
// Data, all under syncs/{key}/:
//   library/{id}    a paper's folder, when it was moved, and its record
//   history/{id}    when the reader opened it, from where, how often
//   settings/main   followed arXiv categories
//   settings/prefs  Inbox seen up to, cross-lists shown or not
//   notes/{id}      a paper's highlights and notes
// Each device uploads what changed locally and listens for what changed
// elsewhere since it last looked; the latest change wins.
import type { FirebaseApp } from "firebase/app";
import type { Auth } from "firebase/auth";
import type { Firestore, Unsubscribe } from "firebase/firestore";
import * as library from "../listing/library";
import { categories, categoriesChangedAt, setCategories, type Entry } from "../listing/library";
import { mergeReads, onReadingLogChange, pendingReads, readsUploaded, type ReadEntry } from "../viewer/readingLog";
import { mergeNotes, notesUploaded, onNotesChange, pendingNotes, type Annotation } from "../notes/notes";
import { mergePrefs, onPrefsChange, prefs, prefsChangedAt, type Prefs } from "../listing/prefs";

export interface FirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId?: string;
  /** For testing against the Firebase emulators: their addresses. */
  emulators?: { auth: string; firestore: string };
  /** Where Inline is hosted, for pairing links made in the extension. */
  site?: string;
}

export type SyncStatus = "unconfigured" | "unpaired" | "loading" | "syncing" | "synced" | "error";

export interface SyncState {
  status: SyncStatus;
  lastSync?: number;
  message?: string;
}

const CONFIG_KEY = "inline:firebase-config";
const SYNC_KEY = "inline:sync-key";
const listeners = new Set<(s: SyncState) => void>();
let state: SyncState = { status: "unconfigured" };

function setState(next: Partial<SyncState>) {
  state = { ...state, ...next };
  for (const fn of listeners) fn(state);
}

export function syncState() {
  return state;
}

export function onSyncState(fn: (s: SyncState) => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Whether the config in use was pasted here (else it came with the build). */
export function configPasted(): boolean {
  return localStorage.getItem(CONFIG_KEY) !== null;
}

/** The Firebase project: from the build (VITE_FIREBASE_CONFIG) or as pasted in the Sync tab. */
export function firebaseConfig(): FirebaseConfig | null {
  const raw = localStorage.getItem(CONFIG_KEY) ?? (import.meta.env.VITE_FIREBASE_CONFIG as string | undefined);
  if (!raw) return null;
  try {
    const c = JSON.parse(raw) as FirebaseConfig;
    return c.apiKey && c.projectId ? c : null;
  } catch {
    return null;
  }
}

/**
 * Takes a pasted web config: JSON, the object Firebase's console shows, or
 * the console's whole snippet (imports, comments and all). Fields are
 * picked out by name, so whatever surrounds them does not matter.
 */
export function parseConfig(text: string): FirebaseConfig | null {
  // Plain JSON (our own format, which may hold `emulators`).
  try {
    const json = JSON.parse(text.trim()) as FirebaseConfig;
    if (json?.apiKey && json.projectId) return { ...json, apiKey: json.apiKey.trim(), projectId: json.projectId.trim() };
  } catch {
    // Not JSON: read the fields below.
  }
  const field = (name: string) => {
    const m = new RegExp(`["']?\\b${name}["']?\\s*:\\s*["'\`]([^"'\`]*)["'\`]`).exec(text);
    return m?.[1].trim() || undefined;
  };
  const apiKey = field("apiKey");
  const projectId = field("projectId");
  if (!apiKey || !projectId) return null;
  return { apiKey, projectId, authDomain: field("authDomain") ?? `${projectId}.firebaseapp.com`, appId: field("appId"), site: field("site") };
}

export function setFirebaseConfig(config: FirebaseConfig | null) {
  if (config) localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
  else localStorage.removeItem(CONFIG_KEY);
  // A different project needs a fresh start.
  location.reload();
}

// --- Firebase, loaded on demand ------------------------------------------------------

interface Sdk {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  authMod: typeof import("firebase/auth");
  fs: typeof import("firebase/firestore");
}
let sdk: Promise<Sdk> | undefined;

function load(config: FirebaseConfig): Promise<Sdk> {
  sdk ??= (async () => {
    const [{ initializeApp }, authMod, fs] = await Promise.all([import("firebase/app"), import("firebase/auth"), import("firebase/firestore")]);
    const app = initializeApp({ apiKey: config.apiKey, authDomain: config.authDomain, projectId: config.projectId, appId: config.appId });
    const auth = authMod.initializeAuth(app, { persistence: [authMod.indexedDBLocalPersistence, authMod.browserLocalPersistence] });
    const db = fs.getFirestore(app);
    if (config.emulators) {
      authMod.connectAuthEmulator(auth, config.emulators.auth, { disableWarnings: true });
      const [host, port] = config.emulators.firestore.split(":");
      fs.connectFirestoreEmulator(db, host, Number(port));
    }
    return { app, auth, db, authMod, fs };
  })();
  return sdk;
}

/** This device's sync key, if it syncs. */
export function syncKey(): string | null {
  return localStorage.getItem(SYNC_KEY);
}

/**
 * On Firebase Hosting, the project's web config is served at
 * /__/firebase/init.json: a site hosted there configures itself.
 */
async function hostedConfig(): Promise<FirebaseConfig | null> {
  if (!/^https?:$/.test(location.protocol)) return null;
  try {
    const res = await fetch("/__/firebase/init.json", { cache: "no-cache" });
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("json")) return null;
    const c = (await res.json()) as FirebaseConfig;
    return c.apiKey && c.projectId ? { apiKey: c.apiKey, authDomain: c.authDomain, projectId: c.projectId, appId: c.appId } : null;
  } catch {
    return null;
  }
}

/** Starts sync if a project is configured and this device has a key. */
export async function initSync() {
  let config = firebaseConfig();
  if (!config) {
    config = await hostedConfig();
    if (config) localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
  }
  if (!config) return setState({ status: "unconfigured" });
  const key = syncKey();
  if (!key) return setState({ status: "unpaired" });
  setState({ status: "loading" });
  try {
    const s = await load(config);
    if (!s.auth.currentUser) await s.authMod.signInAnonymously(s.auth);
    detach();
    await attach(key, s);
  } catch (err) {
    setState({ status: "error", message: errorText(err) });
  }
}

/** Starts syncing on this device with a new key (the first device). */
export async function startSyncing() {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  localStorage.setItem(SYNC_KEY, base64url(bytes));
  await initSync();
}

/** Stops syncing here: forgets the key (the data stays for other devices). */
export function stopSyncing() {
  detach();
  localStorage.removeItem(SYNC_KEY);
  setState({ status: firebaseConfig() ? "unpaired" : "unconfigured", lastSync: undefined, message: undefined });
}

/**
 * The link another device opens to join: this page's address (or, from
 * the extension, the project's web site) with "#pair=" and the key and
 * config, encoded. As a QR code, a phone's camera opens it.
 */
export function pairingLink(): string | null {
  const config = firebaseConfig();
  const key = syncKey();
  if (!config || !key) return null;
  const here = /^https?:$/.test(location.protocol) ? location.origin + location.pathname : null;
  return `${config.site ?? here ?? `https://${config.projectId}.web.app/`}#pair=${encodePairing(key, config)}`;
}

/** The "#pair=" payload: key and config, as base64url JSON. */
export function encodePairing(key: string, config: FirebaseConfig): string {
  return base64url(new TextEncoder().encode(JSON.stringify({ k: key, c: config })));
}

/** Key and config from text holding "#pair=…"; null if it holds none. */
export function decodePairing(text: string): { key: string; config: FirebaseConfig } | null {
  const m = /#pair=([\w-]+)/.exec(text.trim());
  if (!m) return null;
  try {
    const { k, c } = JSON.parse(new TextDecoder().decode(fromBase64url(m[1]))) as { k: string; c: FirebaseConfig };
    return k && k.length >= 20 && c?.apiKey && c.projectId ? { key: k, config: c } : null;
  } catch {
    return null;
  }
}

/**
 * Joins the sync a pairing link (or its "#pair=…" part) holds. Returns
 * false when the text holds none.
 */
export function pairFromLink(text: string): boolean {
  const pairing = decodePairing(text);
  if (!pairing) return false;
  const same = firebaseConfig()?.projectId === pairing.config.projectId;
  localStorage.setItem(CONFIG_KEY, JSON.stringify(pairing.config));
  localStorage.setItem(SYNC_KEY, pairing.key);
  // Another project: start afresh; the same: just listen under the key.
  if (!same && sdk) location.reload();
  else void initSync();
  return true;
}

function base64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64url(text: string): Uint8Array {
  const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

// --- The sync itself ----------------------------------------------------------------

let stops: Unsubscribe[] = [];
let pushTimer: number | undefined;
let current: { key: string; s: Sdk } | undefined;

function detach() {
  for (const stop of stops) stop();
  stops = [];
  current = undefined;
  clearTimeout(pushTimer);
}

const sinceKey = (uid: string, what: string) => `inline:sync:${uid}:${what}`;
const since = (uid: string, what: string) => Number(localStorage.getItem(sinceKey(uid, what))) || 0;
const setSince = (uid: string, what: string, t: number) => {
  if (t > since(uid, what)) localStorage.setItem(sinceKey(uid, what), String(t));
};
/** Firestore document ids cannot hold "/" (old-style ids: astro-ph/0410680). */
const docId = (arxivId: string) => arxivId.replace(/\//g, "|");

async function attach(key: string, s: Sdk) {
  current = { key, s };
  setState({ status: "syncing", message: undefined });
  const { fs, db } = s;
  const uid = key; // the watermarks below are per sync key
  // First time on this device for this key: upload everything moved here.
  const firstKey = sinceKey(uid, "first");
  if (!localStorage.getItem(firstKey)) {
    await library.markMovedDirty();
    localStorage.setItem(firstKey, "1");
  }

  const fail = (err: unknown) => setState({ status: "error", message: errorText(err) });
  const libCol = fs.collection(db, "syncs", key, "library");
  const onLibrary = (watermark: string, field: "changed" | "updated") => async (snap: { docs: { data(): unknown }[] }) => {
    const remote = snap.docs.map((d) => d.data() as Entry & { updated?: number });
    if (remote.length) {
      await library.merge(remote);
      setSince(uid, watermark, Math.max(...remote.map((r) => r[field] ?? 0)));
    }
    synced();
  };
  // Folder moves (all versions write "changed"), and any change, tags too
  // ("updated", written since tags; older documents lack it).
  stops.push(fs.onSnapshot(fs.query(libCol, fs.where("changed", ">", since(uid, "library"))), onLibrary("library", "changed"), fail));
  stops.push(fs.onSnapshot(fs.query(libCol, fs.where("updated", ">", since(uid, "library-updated"))), onLibrary("library-updated", "updated"), fail));
  const logCol = fs.collection(db, "syncs", key, "history");
  stops.push(
    fs.onSnapshot(
      fs.query(logCol, fs.where("at", ">", since(uid, "history"))),
      (snap) => {
        const remote = snap.docs.map((d) => d.data() as ReadEntry);
        if (remote.length) {
          mergeReads(remote);
          setSince(uid, "history", Math.max(...remote.map((r) => r.at)));
        }
      },
      fail,
    ),
  );
  const settings = fs.doc(db, "syncs", key, "settings", "main");
  stops.push(
    fs.onSnapshot(
      settings,
      (snap) => {
        const d = snap.data() as { categories?: string[]; at?: number } | undefined;
        if (d?.categories && (d.at ?? 0) > categoriesChangedAt()) setCategories(d.categories, d.at);
      },
      fail,
    ),
  );
  stops.push(
    fs.onSnapshot(
      fs.doc(db, "syncs", key, "settings", "prefs"),
      (snap) => {
        const d = snap.data() as Partial<Prefs> | undefined;
        if (d) mergePrefs(d);
      },
      fail,
    ),
  );
  const notesCol = fs.collection(db, "syncs", key, "notes");
  stops.push(
    fs.onSnapshot(
      fs.query(notesCol, fs.where("changed", ">", since(uid, "notes"))),
      (snap) => {
        const remote = snap.docs.map((d) => d.data() as { arxivId: string; items: (Omit<Annotation, "rects"> & { rects: number[] })[]; changed: number });
        for (const r of remote) mergeNotes(r.arxivId, r.items.map(fromFirestore));
        if (remote.length) setSince(uid, "notes", Math.max(...remote.map((r) => r.changed)));
      },
      fail,
    ),
  );
  const offNotes = onNotesChange(schedulePush);
  stops.push(() => void offNotes());
  const offLib = library.onLibraryChange(schedulePush);
  const offLog = onReadingLogChange(schedulePush);
  const offPrefs = onPrefsChange(schedulePush);
  stops.push(() => void offLib(), () => void offLog(), () => void offPrefs());
  schedulePush();
}

function synced() {
  setState({ status: "synced", lastSync: Date.now(), message: undefined });
}

/** Uploads local changes shortly after they happen, in batches. */
function schedulePush() {
  clearTimeout(pushTimer);
  pushTimer = window.setTimeout(() => void push(), 1200);
}

export function syncNow() {
  void push();
}

async function push() {
  if (!current) return;
  const { key, s } = current;
  const uid = key;
  const { fs, db } = s;
  try {
    const entries = await library.pending();
    const reads = pendingReads();
    const catAt = categoriesChangedAt();
    const pushSettings = catAt > since(uid, "settings-pushed");
    const prefsAt = prefsChangedAt();
    const pushPrefs = prefsAt > since(uid, "prefs-pushed");
    const notes = pendingNotes();
    if (!entries.length && !reads.length && !pushSettings && !notes.length && !pushPrefs) return;
    setState({ status: "syncing" });
    // Firestore batches hold up to 500 writes.
    for (let i = 0; i < entries.length; i += 400) {
      const batch = fs.writeBatch(db);
      for (const e of entries.slice(i, i + 400)) {
        const { dirty: _dirty, ...data } = e;
        // Huge collaborations: the first authors say enough.
        const updated = Math.max(data.changed, data.tagsChanged ?? 0);
        batch.set(fs.doc(db, "syncs", key, "library", docId(e.arxivId)), JSON.parse(JSON.stringify({ ...data, authors: data.authors.slice(0, 50), updated })));
      }
      await batch.commit();
      await library.uploaded(entries.slice(i, i + 400));
    }
    if (reads.length) {
      const batch = fs.writeBatch(db);
      for (const r of reads.slice(0, 400)) {
        const { dirty: _dirty, ...data } = r;
        batch.set(fs.doc(db, "syncs", key, "history", docId(r.arxivId)), JSON.parse(JSON.stringify(data)));
      }
      await batch.commit();
      readsUploaded(reads.slice(0, 400));
    }
    if (notes.length) {
      const batch = fs.writeBatch(db);
      for (const n of notes.slice(0, 400)) {
        const changed = Math.max(0, ...n.items.map((a) => a.changed));
        const items = n.items.map(toFirestore);
        batch.set(fs.doc(db, "syncs", key, "notes", docId(n.arxivId)), JSON.parse(JSON.stringify({ arxivId: n.arxivId, items, changed })));
      }
      await batch.commit();
      notesUploaded(notes.slice(0, 400));
    }
    if (pushSettings) {
      await fs.setDoc(fs.doc(db, "syncs", key, "settings", "main"), { categories: categories(), at: catAt });
      setSince(uid, "settings-pushed", catAt);
    }
    if (pushPrefs) {
      await fs.setDoc(fs.doc(db, "syncs", key, "settings", "prefs"), prefs());
      setSince(uid, "prefs-pushed", prefsAt);
    }
    synced();
  } catch (err) {
    setState({ status: "error", message: errorText(err) });
  }
}

/** Firestore holds no arrays of arrays: a highlight's line boxes travel flattened. */
function toFirestore(a: Annotation) {
  const { rects, ...rest } = a;
  return { ...rest, rects: rects.flat() };
}

function fromFirestore(a: Omit<Annotation, "rects"> & { rects: number[] }): Annotation {
  const rects: number[][] = [];
  for (let i = 0; i + 3 < a.rects.length; i += 4) rects.push(a.rects.slice(i, i + 4));
  return { ...a, rects };
}

export function errorText(err: unknown): string {
  const code = (err as { code?: string })?.code;
  const known: Record<string, string> = {
    "auth/invalid-credential": "Wrong email or password.",
    "auth/wrong-password": "Wrong email or password.",
    "auth/user-not-found": "No account with this email: create one.",
    "auth/email-already-in-use": "An account with this email exists: sign in.",
    "auth/weak-password": "Use a password of at least 6 characters.",
    "auth/invalid-email": "That email address does not look right.",
    "auth/api-key-not-valid.-please-pass-a-valid-api-key.":
      "Firebase did not accept the API key. Compare it with the console (Project settings → Your apps → Config), and check the key has no restrictions blocking Identity Toolkit in Google Cloud (APIs & Services → Credentials).",
    "auth/invalid-api-key": "Firebase did not accept the API key: compare it with the console (Project settings → Your apps → Config).",
    "auth/configuration-not-found": "Authentication is not set up in this project: in the console open Authentication, click Get started, and enable Anonymous.",
    "auth/operation-not-allowed": "Anonymous sign-in is off in this Firebase project (Authentication → Sign-in method → Anonymous).",
    "auth/admin-restricted-operation": "Anonymous sign-in is off in this Firebase project (Authentication → Sign-in method → Anonymous).",
    "auth/network-request-failed": "No connection to Firebase.",
    "permission-denied": "Firestore refused: check the project's security rules (see README).",
  };
  return (code && known[code]) || (err instanceof Error ? err.message : String(err));
}
