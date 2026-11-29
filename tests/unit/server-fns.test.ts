import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// TanStack Start only compiles a server function when it is written as a direct
// `createServerFn(...)` chain; anything else ships the handler to the browser.
describe("server functions are direct createServerFn chains", () => {
  const dir = join(process.cwd(), "src", "lib");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".functions.ts"))) {
    it(file, () => {
      const src = readFileSync(join(dir, file), "utf8");
      const exports = [...src.matchAll(/^export const (\w+) =\s*([^\n]*)/gm)];
      expect(exports.length).toBeGreaterThan(0);
      for (const [, name, rhs] of exports) {
        expect(rhs, `${file}: ${name}`).toMatch(/^createServerFn\(/);
      }
    });
  }
});
