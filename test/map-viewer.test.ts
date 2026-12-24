import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { loadSrc } from '../artifact/tools/load-src.mjs';

// Who is looking at a map on claude.ai: the owner, an Editor or a viewer (the page's own viewerOf).
const { viewerOf } = loadSrc(['plan/store.js'], { uuid4: randomUUID });
const no = async () => false, yes = async () => true, fails = async () => { throw new Error('x'); };

test('viewer: an Editor plans, others look, and neither uses a server of their own', async () => {
  const id = async () => 'u_1', none = async () => null;
  assert.deepEqual(await viewerOf({ isOwner: yes, canEdit: yes, id }), { guest: false, readOnly: false });
  assert.deepEqual(await viewerOf({ isOwner: no, canEdit: yes, id }), { guest: true, readOnly: false });
  assert.deepEqual(await viewerOf({ isOwner: no, canEdit: yes, id: none }), { guest: true, readOnly: false }, 'an outside Editor may have no id');
  assert.deepEqual(await viewerOf({ isOwner: no, canEdit: no, id }), { guest: true, readOnly: true });
});

test('viewer: when claude.ai does not say who it is, the computer stays usable and storage stays the judge', async () => {
  assert.deepEqual(await viewerOf(null), { guest: false, readOnly: false });
  assert.deepEqual(await viewerOf({ isOwner: yes }), { guest: false, readOnly: false }, 'npm start');
  assert.deepEqual(await viewerOf({ isOwner: fails, canEdit: no }), { guest: false, readOnly: false });
  assert.deepEqual(await viewerOf({ isOwner: no, canEdit: fails, id: fails }), { guest: false, readOnly: true });
});
