import { test } from 'node:test';
import assert from 'node:assert/strict';
import { joinNotes, NOTE_WINDOW_MS, pickNotesForReel, pickReelForNote } from '../lib/notes.js';

const T = 1_727_600_000_000;
const r = (id: string, senderId: string, at: number) => ({ id, senderId, at });

test('pickReelForNote: note after reel (normal order), picks latest before', () => {
  const reels = [r('a', 's', T - 120_000), r('b', 's', T - 30_000)];
  assert.equal(pickReelForNote({ senderId: 's', at: T }, reels)?.id, 'b');
});

test('pickReelForNote: reel stored after note (out of order) still matches', () => {
  assert.equal(pickReelForNote({ senderId: 's', at: T }, [r('late', 's', T + 60_000)])?.id, 'late');
});

test('pickReelForNote: prefers a reel before the note over one after', () => {
  const reels = [r('after', 's', T + 5_000), r('before', 's', T - 100_000)];
  assert.equal(pickReelForNote({ senderId: 's', at: T }, reels)?.id, 'before');
});

test('pickReelForNote: outside window / other sender → null', () => {
  assert.equal(pickReelForNote({ senderId: 's', at: T }, [r('old', 's', T - NOTE_WINDOW_MS - 1)]), null);
  assert.equal(pickReelForNote({ senderId: 's', at: T }, [r('fut', 's', T + NOTE_WINDOW_MS + 1)]), null);
  assert.equal(pickReelForNote({ senderId: 's', at: T }, [r('x', 'other', T - 1000)]), null);
  assert.equal(pickReelForNote({ senderId: 's', at: T }, [r('edge', 's', T - NOTE_WINDOW_MS)])?.id, 'edge');
  assert.equal(pickReelForNote({ senderId: 's', at: T }, []), null);
});

test('pickNotesForReel: earlier notes within window, same sender, chronological', () => {
  const notes = [
    r('n2', 's', T - 10_000),
    r('n1', 's', T - 100_000),
    r('tooOld', 's', T - NOTE_WINDOW_MS - 1),
    r('other', 'x', T - 5_000),
    r('after', 's', T + 1_000),
  ];
  assert.deepEqual(pickNotesForReel({ senderId: 's', at: T }, notes).map((n) => n.id), ['n1', 'n2']);
  assert.deepEqual(pickNotesForReel({ senderId: 's', at: T }, []), []);
});

test('joinNotes', () => {
  assert.equal(joinNotes('a', null, ' ', undefined, 'b '), 'a\nb');
  assert.equal(joinNotes(null, ''), null);
});
