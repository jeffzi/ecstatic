/** Imports every entry of an installed package: `node import-exports.ts <package-name>`. */

import { readFileSync } from "node:fs";
import { join } from "node:path";

const name = process.argv[2];
if (name === undefined) {
  throw new Error("usage: node import-exports.ts <package-name>");
}

const manifest: unknown = JSON.parse(
  readFileSync(join(process.cwd(), "node_modules", name, "package.json"), "utf8"),
);
if (
  typeof manifest !== "object" ||
  manifest === null ||
  !("exports" in manifest) ||
  typeof manifest.exports !== "object" ||
  manifest.exports === null
) {
  throw new Error(`${name} has no exports map`);
}
for (const subpath of Object.keys(manifest.exports)) {
  const specifier = name + subpath.slice(1);
  try {
    await import(specifier);
  } catch (error) {
    throw new Error(`failed to import ${specifier}`, { cause: error });
  }
}
