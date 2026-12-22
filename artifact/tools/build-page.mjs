#!/usr/bin/env node
// The map's rules (which place is it, is the quote real, what is one place, does a day fit) live in artifact/src as
// small modules of their own, tested by importing them. map.html stays one file you can publish: it holds a copy of
// each, between "// <src NAME>" and "// </src NAME>". After a change in artifact/src: npm run build-page
// (a test fails when the copies are behind).
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PAGE = fileURLToPath(new URL("../map.html", import.meta.url));
const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
/** A module as plain script: no import lines (the page has one scope), no `export`, no head comment. */
const inline = (js) => js.replace(/^\/\*\*[\s\S]*?\*\/\n/, "").replace(/^import .*\n/gm, "").replace(/^export /gm, "").trim();

export const page = () => read(PAGE);
export function buildPage(html = page()) {
  return html.replace(/(\/\/ <src ([\w.-]+)>.*\n)[\s\S]*?(\/\/ <\/src \2>)/g, (_, open, name, close) =>
    open + inline(read(fileURLToPath(new URL("../src/" + name, import.meta.url)))) + "\n" + close);
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(PAGE, buildPage());
  console.error("artifact/map.html is up to date with artifact/src");
}
