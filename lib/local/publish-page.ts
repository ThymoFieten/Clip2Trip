/**
 * The page that gets published: artifact/map.html as one complete HTML file, without its comments and spare spaces.
 * That makes it about 30% smaller, which counts because Claude reads the whole page before a first publish. Names stay
 * as they are, so an error report still says where it happened. Apart from publish.ts because it needs esbuild, a
 * development tool.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { transformSync } from 'esbuild';

/** What claude.ai needs around map.html, which starts at its <title>: the character set above all. */
const HEAD =
  '<!doctype html><html><head><meta charset=utf8><meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover">' +
  '<style>:root{color-scheme:light;box-sizing:border-box;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}' +
  'html{scroll-padding-top:env(safe-area-inset-top,0px)}body{margin:0;padding:0;font:14px -apple-system,BlinkMacSystemFont,sans-serif;background:#fff;color:#000}' +
  'img{max-width:100%}[hidden]:not([hidden=until-found i]){display:none!important}</style></head><body>\n' +
  '<!-- Built from artifact/map.html in github.com/ThymoFieten/clip2trip (npm run prepare-map): change it there, not here. -->\n';

/** Lines stay under about this many characters, so tools that cut long lines still show all of the page. */
const LINE = 500;

/** map.html without comments and spare spaces in its <style> and inline <script> blocks. */
export function slimPage(map: string): string {
  return map.replace(/\r\n/g, '\n').replace(/<(style|script)>\n?([\s\S]*?)<\/\1>/g, (_, tag: string, code: string) => {
    const out = transformSync(code, { loader: tag === 'style' ? 'css' : 'js', minifyWhitespace: true, lineLimit: LINE, charset: 'utf8', legalComments: 'none' });
    return `<${tag}>${out.code.trimEnd()}\n</${tag}>`;
  });
}

export const publishPage = (map: string): string => `${HEAD}${slimPage(map).trimEnd()}\n</body></html>`;

/** Writes dist/map/index.html and returns its path. */
export function writePublishPage(root: string): string {
  const dir = join(root, 'dist', 'map');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'index.html');
  writeFileSync(path, publishPage(readFileSync(join(root, 'artifact', 'map.html'), 'utf8')));
  return path;
}
