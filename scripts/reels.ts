/**
 * Command line for the local app. Normally the map's Update button does the pulling (through the
 * local MCP server in the Claude desktop app); these are for setup and checks.
 *   npm run reels add-user <Name> <instagram username>
 *   npm run reels users | status            users also lists join requests (people who DMed the bot)
 *   npm run reels fetch [no-replies]        one pull by hand (quit the Claude app first)
 *   npm run reels backup                    a backup now (the MCP server also makes one a day); lists them
 *   npm run reels report [key]              how well the model read the reels, by prompt version and model (key: the
 *                                          reels you corrected, as an answer key in JSON)
 *   npm run reels restore <file>            put a backup back (quit the Claude app first; the current folder is kept)
 * CLIP2TRIP_DB overrides the database folder (default data/pglite), CLIP2TRIP_BACKUPS the backups folder (default data/backups).
 */
import { dbDir, pull, useRepoRoot } from '../lib/local/app.js';
import { backupsDir, KEEP, listBackups, restoreBackup, sizeText, writeBackup } from '../lib/local/backup.js';
import { openStoreWaiting } from '../lib/local/shared-store.js';
import { ytdlpVersion } from '../lib/local/ytdlp.js';
import { errMsg } from '../lib/local/util.js';
import { commandWords } from '../lib/local/words.js';

useRepoRoot();

function fail(text: string): never {
  console.error(`\n${text}`);
  process.exit(1);
}

async function main(): Promise<void> {
  const [cmd = 'status', ...args] = process.argv.slice(2);
  if (!['add-user', 'users', 'status', 'fetch', 'backup', 'restore', 'report'].includes(cmd)) {
    fail(`Unknown command "${cmd}". Use add-user, users, status, fetch, backup, restore or report.`);
  }
  if (cmd === 'restore') return restore(args[0]);
  const store = await openStoreWaiting(dbDir(), 15_000).catch((e) => fail(errMsg(e)));
  try {
    if (cmd === 'add-user') {
      const [name, username] = args;
      if (!name || !username) fail('Usage: npm run reels add-user <Name> <instagram username>');
      const u = await store.addUser(name, username);
      console.log(`Added ${u.name} (@${u.ig_username}) as person ${u.slot}. (Easier: they DM the bot and you press Accept in the map.) The next Update reads every chat again, so DMs they already sent come in too.`);
    } else if (cmd === 'users') {
      const links = await store.links();
      for (const u of await store.listUsers()) {
        const ig = u.ig_username || u.igsid ? `@${u.ig_username ?? '?'}  ${u.igsid ? 'linked' : 'waiting for their first DM'}` : '';
        const other = links.filter((l) => l.user_id === u.id).map((l) => `${l.sender_id}${l.username ? ` @${l.username}` : ''}`);
        console.log(`${u.slot}. ${u.name}  ${[ig, ...other].filter(Boolean).join(', ') || 'no account linked'}`);
      }
      const reqs = await store.listJoinRequests();
      if (reqs.length) console.log(`
Want to join (accept or ignore them in the map's inbox):`);
      for (const r of reqs) console.log(`   @${r.username ?? r.igsid}  ${r.name ?? '(no name yet)'}${r.status === 'ignored' ? '  ignored' : ''}`);
    } else if (cmd === 'status') {
      console.log(`Database: ${dbDir()}`);
      console.log(`People: ${(await store.listUsers()).length}`);
      console.log(`Rows by status: ${JSON.stringify(await store.countByStatus())}`);
      const last = listBackups()[0];
      console.log(`Last backup: ${last ? `${last.file} (${sizeText(last.bytes)})` : 'none yet'}`);
    } else if (cmd === 'report') {
      const { readReport } = await import('../lib/local/report.js');
      const r = await readReport(store);
      if (commandWords(args).has('key')) console.log(JSON.stringify(r.key, null, 2));
      else if (!r.lines.length) console.log('No reel read with a trace yet: they are kept from this version on.');
      else
        for (const l of r.lines)
          console.log(`${l.group}: ${l.reels} reels, ${l.placed} placed (${l.corrected} of them corrected by hand afterwards), ${l.unplaced} need a spot, ${l.skipped} skipped; ` +
            `${(l.calls / l.reels).toFixed(1)} calls and ${Math.round(l.seconds / l.reels)} s a reel${l.tokens ? `, ${Math.round(l.tokens / l.reels)} tokens a reel` : ''}`);
    } else if (cmd === 'backup') {
      const b = await writeBackup(store);
      console.log(`Backup written: ${b.path} (${sizeText(b.bytes)})`);
      printBackups();
    } else {
      const v = await ytdlpVersion();
      if (!v) fail('yt-dlp is required. Install it (Windows: winget install yt-dlp, macOS: brew install yt-dlp, else: pip install yt-dlp) and open a new terminal.');
      if ((await store.listUsers()).length === 0) fail('Nobody in users yet. Add yourself first: npm run reels add-user <Name> <your instagram username>');
      const r = await pull(store, { replies: !commandWords(args).has('no-replies'), log: console.log });
      console.log(JSON.stringify(r, null, 2));
    }
  } finally {
    await store.close();
  }
}

function printBackups(): void {
  const all = listBackups();
  console.log(`
Backups in ${backupsDir()} (newest first, up to ${KEEP} kept):`);
  for (const b of all) console.log(`   ${b.file}  ${sizeText(b.bytes)}`);
}

async function restore(file: string | undefined): Promise<void> {
  if (!file) {
    printBackups();
    fail('Usage: npm run reels restore <file>   (a file from the list above, or a path)');
  }
  const path = listBackups().find((b) => b.file === file)?.path ?? file;
  const r = await restoreBackup(path, dbDir()).catch((e) => fail(errMsg(e)));
  console.log(`Restored ${path} into ${dbDir()}.`);
  if (r.previous) console.log(`The database as it was is kept in ${r.previous} (delete it once all looks right).`);
  const store = await openStoreWaiting(dbDir(), 15_000);
  try {
    console.log(`People: ${(await store.listUsers()).length}, rows by status: ${JSON.stringify(await store.countByStatus())}`);
  } finally {
    await store.close();
  }
}

main().catch((e) => fail(errMsg(e)));
