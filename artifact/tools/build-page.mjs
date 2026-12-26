#!/usr/bin/env node
// The map is written in artifact/src: page.html, and the .css and .js files it names in "@include" lines. This puts them
// together into artifact/map.html, the one file you can publish. The page is one script with one scope, so the order
// in page.html counts. After a change in artifact/src: npm run build-page (a test fails when map.html is behind).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const PAGE = at("../map.html");
const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const INCLUDE = /^@include (.+)\n/gm;
const SRC = at("../src");
const template = (src = SRC) => read(join(src, "page.html"));

/** The files page.html names, in its order. `src`: another version of artifact/src (npm run test-model against). */
export const pageFiles = (src = SRC) => [...template(src).matchAll(INCLUDE)].map((m) => m[1]);

/** A source file as it stands in the page: a .js file without its head (comments, imports, one empty line) and `export`. */
export function pagePart(name, src = SRC) {
  const text = read(join(src, name));
  if (!name.endsWith(".js")) return text;
  return text.replace(/^(?:\/\*[\s\S]*?\*\/\n|import [^;]*;\n)*\n?/, "").replace(/^export /gm, "");
}

export const page = () => read(PAGE);
export const buildPage = () => template().replace(INCLUDE, (_, name) => pagePart(name));

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(PAGE, buildPage());
  console.error("artifact/map.html is up to date with artifact/src");
}
