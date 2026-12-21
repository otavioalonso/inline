import { describe, expect, it } from "vitest";
import { decodePairing, encodePairing, parseConfig } from "./sync";

describe("parseConfig", () => {
  it("reads JSON", () => {
    expect(parseConfig('{"apiKey":"k","authDomain":"p.firebaseapp.com","projectId":"p"}')?.projectId).toBe("p");
  });
  it("reads the console's JavaScript snippet", () => {
    const snippet = `// Your web app's Firebase configuration
const firebaseConfig = {
  apiKey: "AIzaSyX",
  authDomain: 'inline-1.firebaseapp.com',
  projectId: "inline-1",
  storageBucket: "inline-1.appspot.com",
  appId: "1:2:web:3",
};`;
    const c = parseConfig(snippet);
    expect(c?.apiKey).toBe("AIzaSyX");
    expect(c?.authDomain).toBe("inline-1.firebaseapp.com");
    expect(c?.projectId).toBe("inline-1");
  });
  it("refuses other text", () => expect(parseConfig("hello")).toBeNull());
  it("reads the console's full snippet: imports, comments, URLs and all", () => {
    const full = `// Import the functions you need from the SDKs you need
import { initializeApp } from "firebase/app";
import { getAnalytics } from "firebase/analytics";
// TODO: Add SDKs for Firebase products that you want to use
// https://firebase.google.com/docs/web/setup#available-libraries

// Your web app's Firebase configuration
// For Firebase JS SDK v7.20.0 and later, measurementId is optional
const firebaseConfig = {
  apiKey: "AIzaSyD-abc_123XYZ",
  authDomain: "inline-test.firebaseapp.com",
  databaseURL: "https://inline-test-default-rtdb.firebaseio.com",
  projectId: "inline-test",
  storageBucket: "inline-test.firebasestorage.app",
  messagingSenderId: "1234567",
  appId: "1:1234567:web:abcdef",
  measurementId: "G-ABC"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);
const analytics = getAnalytics(app);`;
    const c = parseConfig(full);
    expect(c?.apiKey).toBe("AIzaSyD-abc_123XYZ");
    expect(c?.projectId).toBe("inline-test");
    expect(c?.appId).toBe("1:1234567:web:abcdef");
  });
  it("trims stray spaces around values", () => {
    expect(parseConfig('{ apiKey: " AIzaSyX ", projectId: "p", authDomain: "p.firebaseapp.com" }')?.apiKey).toBe("AIzaSyX");
  });
});

describe("pairing links", () => {
  const config = { apiKey: "AIzaSyX", authDomain: "inline-1.firebaseapp.com", projectId: "inline-1", appId: "1:2:web:3" };
  it("carries the key and config through a URL", () => {
    const link = `https://inline-1.web.app/#pair=${encodePairing("k".repeat(24), config)}`;
    expect(link).toMatch(/^[\w:/.#=-]+$/); // nothing to escape
    expect(decodePairing(link)).toEqual({ key: "k".repeat(24), config });
  });
  it("refuses links without a pairing, or with a short key", () => {
    expect(decodePairing("https://inline-1.web.app/")).toBeNull();
    expect(decodePairing(`#pair=${encodePairing("short", config)}`)).toBeNull();
  });
});
