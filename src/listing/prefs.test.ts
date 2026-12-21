import { beforeEach, describe, expect, it } from "vitest";
import { compareIds, hideCrossLists, inboxSeen, mergePrefs, prefsChangedAt, setHideCrossLists, setInboxSeen } from "./prefs";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  globalThis.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  } as Storage;
});

describe("arXiv id order", () => {
  it("compares by month, then number", () => {
    expect(compareIds("2612.31355", "2612.9876")).toBeGreaterThan(0);
    expect(compareIds("2601.00001", "2512.99999")).toBeGreaterThan(0);
    expect(compareIds("2612.04510v2", "2612.04510")).toBe(0);
  });
});

describe("Inbox seen mark", () => {
  it("only moves forward, here and from other devices", () => {
    setInboxSeen("2612.31355");
    setInboxSeen("2612.30000");
    expect(inboxSeen()).toBe("2612.31355");
    mergePrefs({ inboxSeen: "2612.31400", at: 1 });
    expect(inboxSeen()).toBe("2612.31400");
    mergePrefs({ inboxSeen: "2612.00001", at: Date.now() + 1e6 });
    expect(inboxSeen()).toBe("2612.31400");
  });

  it("takes the latest choice for cross-lists", () => {
    setHideCrossLists(true, 100);
    mergePrefs({ hideCrossLists: false, at: 50 });
    expect(hideCrossLists()).toBe(true);
    mergePrefs({ hideCrossLists: false, at: 200 });
    expect(hideCrossLists()).toBe(false);
    expect(prefsChangedAt()).toBe(200);
  });
});
