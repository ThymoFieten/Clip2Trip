import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildPage } from '../artifact/tools/build-page.mjs';
import { ROOT } from '../lib/local/app.js';
import { DEV_TOOLS, manifest, pickVersion } from '../scripts/build-mcpb.js';

test('extension manifest: server name, every MCP tool, folder passed as CLIP2TRIP_HOME', () => {
  const m = manifest('1.2.3');
  assert.equal(m.name, 'clip2trip', 'the map calls host:clip2trip');
  const asked = /const SERVER = "host:([^"]+)"/.exec(buildPage())?.[1];
  assert.equal(m.display_name, asked, 'the desktop app names the extension server after display_name');
  assert.equal(m.version, '1.2.3');
  assert.equal(m.icon, 'icon.png');
  const png = readFileSync(`${ROOT}/docs/brand/icon.png`);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [512, 512], 'the extension icon is a 512 px PNG');
  assert.equal(m.server.mcp_config.env.CLIP2TRIP_HOME, '${user_config.clip2trip_folder}');
  const registered = [...readFileSync(`${ROOT}/lib/local/tools.ts`, "utf8").matchAll(/registerTool\(\s*'([a-z_]+)'/g)].map((x) => x[1]).sort();
  assert.deepEqual(m.tools.map((t) => t.name).sort(), registered.filter((t) => !DEV_TOOLS.includes(t!)));
  assert.ok(m.tools.every((t) => t.description.length > 10), 'the install screen says what each tool does');
  assert.ok(!m.tools.some((t) => /sql|query/.test(t.name)), 'no raw SQL tool in the extension');
  // The SQL tools are registered only behind the developer switch.
  const src = readFileSync(`${ROOT}/lib/local/tools.ts`, "utf8");
  const gate = src.indexOf("if (setting('SQL_TOOLS') === '1')");
  for (const t of DEV_TOOLS) assert.ok(src.indexOf(`'${t}'`, gate) > gate && gate > 0, `${t} only with CLIP2TRIP_SQL_TOOLS=1`);
});

test('extension version: the release on main, unless --version says otherwise', () => {
  assert.equal(pickVersion(undefined, '0.5.0', '0.1.0'), '0.5.0', 'dev keeps an old number; main has the release');
  assert.equal(pickVersion(undefined, '0.10.0', '0.9.3'), '0.10.0', 'compared as numbers, not text');
  assert.equal(pickVersion(undefined, '0.4.0', '0.5.0'), '0.5.0', 'a main checkout of a newer release keeps its own');
  assert.equal(pickVersion(undefined, null, '0.1.0'), '0.1.0', 'no git: this folder\'s package.json');
  assert.equal(pickVersion('0.6.0', '0.5.0', '0.1.0'), '0.6.0');
  assert.throws(() => pickVersion('', '0.5.0', '0.1.0'), /x\.y\.z/);
});
