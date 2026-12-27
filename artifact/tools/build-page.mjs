// The map is written in artifact/src: page.html, and the .css and .js files it names in "@include" lines. buildPage() puts
// them together into the page, one HTML text. It takes a few ms, so whoever needs the page asks for it here and no built
// copy is kept. The page is one script with one scope, so the order in page.html counts.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const INCLUDE = /^@include (.+)\n/gm;
const SRC = fileURLToPath(new URL("../src", import.meta.url));
const template = (src = SRC) => read(join(src, "page.html"));

/** The files page.html names, in its order. `src`: another version of artifact/src (npm run test-model against). */
export const pageFiles = (src = SRC) => [...template(src).matchAll(INCLUDE)].map((m) => m[1]);

/** A source file as it stands in the page: a .js file without its head (comments, imports, one empty line) and `export`. */
export function pagePart(name, src = SRC) {
  const text = read(join(src, name));
  if (!name.endsWith(".js")) return text;
  return text.replace(/^(?:\/\*[\s\S]*?\*\/\n|import [^;]*;\n)*\n?/, "").replace(/^export /gm, "");
}

/** The whole map, from its <title> on. */
export const buildPage = () => template().replace(INCLUDE, (_, name) => pagePart(name));
