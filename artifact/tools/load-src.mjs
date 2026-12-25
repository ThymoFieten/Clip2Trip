// The map's own code outside a browser, for the tests and the benchmark: whole files from artifact/src, put together the
// way the page has them (one scope, the page's order). Most files need each other in a circle and share one `state`,
// so a normal import gives the whole page, once. This gives a fresh copy on every call, of only the files you name.
// A file that stands on its own (countries.js, geomatch.js, ...) is simply imported.
import { pageFiles, pagePart } from "./build-page.mjs";

const DECLARES = (name) => new RegExp(`^(?:async function|function|const|let) ${name.replace(/\$/g, "\\$")}(?![\\w$])`, "m");
const LISTED = (name) => new RegExp(`^(?:const|let) .*[ ,{]${name.replace(/\$/g, "\\$")} =`, "m"); // the second name of a const, too
const known = new Map(); // per version every name in the page, joined: finds a stand-in for something that is gone

/**
 * `files`: names under artifact/src ("reels/read.js"), or a folder ("plan/"). `standIns`: what takes the place of a name
 * of the page, whether it is in these files or not. What is in neither doesn't exist, and using it throws.
 * The answer has every top-level name of the files.
 * @param {string[]} files
 * @param {Record<string, any>} standIns
 * @param {string} [src] another version of artifact/src (npm run test-model against)
 * @returns {any}
 */
export function loadSrc(files, standIns = {}, src = undefined) {
  const part = (n) => pagePart(n, src), all = pageFiles(src).filter((n) => n.endsWith(".js"));
  for (const f of files) if (!all.some((n) => n === f || (f.endsWith("/") && n.startsWith(f)))) throw new Error(`artifact/src has no ${f}`);
  let code = all.filter((n) => files.some((f) => n === f || (f.endsWith("/") && n.startsWith(f)))).map(part).join("");
  if (!known.has(src)) known.set(src, all.map(part).join(""));
  const names = known.get(src);
  const given = [], replaced = [];
  for (const name of Object.keys(standIns)) {
    if (!DECLARES(name).test(names) && !LISTED(name).test(names) && !(name in globalThis) && !["window", "document", "addEventListener"].includes(name)) throw new Error(`the map has no ${name} to stand in for`);
    if (!DECLARES(name).test(code)) { given.push(name); continue; }
    // A const can't be given another value; the page's functions can.
    code = code.replace(new RegExp(`^const (?=${name.replace(/\$/g, "\\$")}(?![\\w$]))`, "m"), "let ");
    replaced.push(name);
  }
  const look = new Function("__standIns", ...given, `"use strict";\n${code}\n${replaced.map((n) => `${n} = __standIns.${n};`).join("\n")}
return (__name) => eval("typeof " + __name + ' === "undefined" ? undefined : ' + __name);`)(standIns, ...given.map((n) => standIns[n]));
  return new Proxy({}, { get: (own, name) => (name in own || typeof name !== "string" || !/^[\w$]+$/.test(name) ? own[name] : look(name)) });
}
