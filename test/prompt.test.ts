import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import { createPrompter } from '../lib/local/prompt.js';

// lib/local/prompt.ts: the key typed or pasted in setup must not show up on the screen, in a real terminal (readline
// draws the typing) or with piped input (the prompter writes the answer out itself).
const KEY = 'AIzaSyFAKE-abcdefghijklmnopqrstuvwxyz';
function screen() {
  let text = '';
  const out = new Writable({ write(c, _e, cb) { text += c; cb(); } });
  return { out, text: () => text };
}

for (const tty of [true, false]) {
  test(`${tty ? 'terminal' : 'piped input'}: a normal answer shows, the key never does`, async () => {
    const input = new PassThrough(), s = screen();
    const p = createPrompter(input, s.out, tty);
    const name = p.ask('Name: ');
    input.write('Tom\n');
    assert.equal(await name, 'Tom');
    const key = p.askSecret('API key: ');
    input.write(KEY.slice(0, 10)); // pasted in pieces
    await new Promise((r) => setTimeout(r, 20));
    input.write(KEY.slice(10) + '\n');
    assert.equal(await key, KEY);
    const again = p.yes('Keep it?', false);
    if (tty) input.write('\x1b[A'); // arrow up: no history that could bring the key back
    input.write('y\n');
    assert.equal(await again, true);
    assert.ok(s.text().includes('Tom') && s.text().includes('API key: ') && s.text().includes('Keep it?'));
    assert.ok(!s.text().includes(KEY) && !s.text().includes(KEY.slice(0, 10)), s.text());
    p.close();
    assert.equal(await p.ask('After the end: '), '', 'a closed input answers empty');
    assert.equal(await p.yes('Write this?', true), false, 'and agrees to nothing');
    assert.equal(await p.yes('Keep it?', true, true), true, 'but leaves what is there');
  });
}
