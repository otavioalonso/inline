// Sync between devices through Firebase (Firestore and email sign-in),
// straight from the page: no server code. Off until a Firebase project is
// configured (at build time, or pasted into the Sync tab), and the Firebase
// SDK is only loaded then.
//
// Data, all under users/{uid}/:
//   inline-library/{id}   a paper's folder, when it was moved, and its record
//   inline-history/{id}   when the reader opened it, from where, how often
//   inline-settings/main  followed arXiv categories
// Each device uploads what changed locally and listens for what changed
// elsewhere since it last looked; the latest change wins.
import type { FirebaseApp } from "firebase/app";
import type { Auth, User } from "firebase/auth";
import type { Firestore, Unsubscribe } from "firebase/firestore";
import * as library from "../listing/library";
import { categories, categoriesChangedAt, setCategories, type Entry } from "../listing/library";
import { mergeReads, onReadingLogChange, pendingReads, readsUploaded, type ReadEntry } from "../viewer/readingLog";

export interface FirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId?: string;
  /** For testing against the Firebase emulators: their addresses. */
  emulators?: { auth: string; firestore: string };
}

export type SyncStatus = "unconfigured" | "loading" | "signed-out" | "syncing" | "synced" | "error";

export interface SyncState {
  status: SyncStatus;
  email?: string;
  lastSync?: number;
  message?: string;
}

const CONFIG_KEY = "inline:firebase-config";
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
 * Takes a pasted web config: JSON, or the JavaScript object Firebase's
 * console shows (`const firebaseConfig = { apiKey: "…", … };`).
 */
export function parseConfig(text: string): FirebaseConfig | null {
  const body = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  if (!body) return null;
  try {
    return JSON.parse(body) as FirebaseConfig;
  } catch {
    // Unquoted keys and single quotes, as in the console's snippet.
    const json = body
      .replace(/\/\/.*$/gm, "")
      .replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":')
      .replace(/'([^']*)'/g, '"$1"')
      .replace(/,\s*}/g, "}");
    try {
      return JSON.parse(json) as FirebaseConfig;
    } catch {
      return null;
    }
  }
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

/** Starts sync if a project is configured: signs back in and listens. */
export async function initSync() {
  const config = firebaseConfig();
  if (!config) return setState({ status: "unconfigured" });
  setState({ status: "loading" });
  try {
    const { auth, authMod } = await load(config);
    authMod.onAuthStateChanged(auth, (user) => {
      detach();
      if (user) void attach(user);
      else setState({ status: "signed-out", email: undefined });
    });
  } catch (err) {
    setState({ status: "error", message: errorText(err) });
  }
}

export async function signIn(email: string, password: string, create = false) {
  const { auth, authMod } = await load(firebaseConfig()!);
  if (create) await authMod.createUserWithEmailAndPassword(auth, email, password);
  else await authMod.signInWithEmailAndPassword(auth, email, password);
}

export async function resetPassword(email: string) {
  const { auth, authMod } = await load(firebaseConfig()!);
  await authMod.sendPasswordResetEmail(auth, email);
}

export async function signOut() {
  const { auth, authMod } = await load(firebaseConfig()!);
  await authMod.signOut(auth);
}

// --- The sync itself ----------------------------------------------------------------

let stops: Unsubscribe[] = [];
let pushTimer: number | undefined;
let current: { uid: string; s: Sdk } | undefined;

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

async function attach(user: User) {
  const s = await load(firebaseConfig()!);
  current = { uid: user.uid, s };
  setState({ status: "syncing", email: user.email ?? undefined, message: undefined });
  const { fs, db } = s;
  const uid = user.uid;
  // First time on this device for this account: upload everything moved here.
  const firstKey = sinceKey(uid, "first");
  if (!localStorage.getItem(firstKey)) {
    await library.markMovedDirty();
    localStorage.setItem(firstKey, "1");
  }

  const fail = (err: unknown) => setState({ status: "error", message: errorText(err) });
  const libCol = fs.collection(db, "users", uid, "inline-library");
  stops.push(
    fs.onSnapshot(
      fs.query(libCol, fs.where("changed", ">", since(uid, "library"))),
      async (snap) => {
        const remote = snap.docs.map((d) => d.data() as Entry);
        if (remote.length) {
          await library.merge(remote);
          setSince(uid, "library", Math.max(...remote.map((r) => r.changed)));
        }
        synced();
      },
      fail,
    ),
  );
  const logCol = fs.collection(db, "users", uid, "inline-history");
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
  const settings = fs.doc(db, "users", uid, "inline-settings", "main");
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
  const offLib = library.onLibraryChange(schedulePush);
  const offLog = onReadingLogChange(schedulePush);
  stops.push(() => void offLib(), () => void offLog());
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
  const { uid, s } = current;
  const { fs, db } = s;
  try {
    const entries = await library.pending();
    const reads = pendingReads();
    const catAt = categoriesChangedAt();
    const pushSettings = catAt > since(uid, "settings-pushed");
    if (!entries.length && !reads.length && !pushSettings) return;
    setState({ status: "syncing" });
    // Firestore batches hold up to 500 writes.
    for (let i = 0; i < entries.length; i += 400) {
      const batch = fs.writeBatch(db);
      for (const e of entries.slice(i, i + 400)) {
        const { dirty: _dirty, ...data } = e;
        // Huge collaborations: the first authors say enough.
        batch.set(fs.doc(db, "users", uid, "inline-library", docId(e.arxivId)), { ...data, authors: data.authors.slice(0, 50) });
      }
      await batch.commit();
      await library.uploaded(entries.slice(i, i + 400));
    }
    if (reads.length) {
      const batch = fs.writeBatch(db);
      for (const r of reads.slice(0, 400)) {
        const { dirty: _dirty, ...data } = r;
        batch.set(fs.doc(db, "users", uid, "inline-history", docId(r.arxivId)), JSON.parse(JSON.stringify(data)));
      }
      await batch.commit();
      readsUploaded(reads.slice(0, 400));
    }
    if (pushSettings) {
      await fs.setDoc(fs.doc(db, "users", uid, "inline-settings", "main"), { categories: categories(), at: catAt });
      setSince(uid, "settings-pushed", catAt);
    }
    synced();
  } catch (err) {
    setState({ status: "error", message: errorText(err) });
  }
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
    "auth/operation-not-allowed": "Email sign-in is off in this Firebase project (Authentication → Sign-in method).",
    "auth/network-request-failed": "No connection to Firebase.",
    "permission-denied": "Firestore refused: check the project's security rules (see README).",
  };
  return (code && known[code]) || (err instanceof Error ? err.message : String(err));
}
