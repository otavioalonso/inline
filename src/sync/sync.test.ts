import { describe, expect, it } from "vitest";
import { parseConfig } from "./sync";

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
});
