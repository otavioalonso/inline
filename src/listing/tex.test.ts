import { describe, expect, it } from "vitest";
import { unescapeTex } from "./tex";

describe("unescapeTex", () => {
  it.each([
    ["a 1.1\\% error", "a 1.1% error"],
    ["Smith \\& Jones", "Smith & Jones"],
    ["Fig.~3", "Fig.\u00a03"],
    ["costs \\$5", "costs $5"],
  ])("%s", (tex, text) => expect(unescapeTex(tex)).toBe(text));
});
