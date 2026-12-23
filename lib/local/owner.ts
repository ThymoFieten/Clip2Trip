/**
 * Setup: which Instagram account the owner sends reels from. A mistake here makes the owner a stranger to their own bot
 * (it would ask them for their name), so the username is read back and the bot's own is refused.
 */
import type { SetupIo } from './prompt.js';
import type { Store } from './store.js';

/** "@Robin.ig", "robin.ig" or a link to the profile → "robin.ig"; null when it cannot be a username. */
export function instagramName(text: string): string | null {
  const t = text.trim();
  const name = (/instagram\.com\/([^/?#\s]+)/i.exec(t)?.[1] ?? t).replace(/^@/, '').toLowerCase();
  return /^[a-z0-9._]{1,30}$/.test(name) ? name : null;
}

/** Null = none given (only Enter, or three answers that cannot be right). `bot`: the bot's username, when known. */
export async function askInstagramName(io: Pick<SetupIo, 'ask' | 'yes' | 'say'>, bot: string | null = null): Promise<string | null> {
  for (let i = 0; i < 3; i++) {
    const a = await io.ask('        Your own Instagram username (the account you will send reels from, not the bot): ');
    if (!a) return null;
    const name = instagramName(a);
    if (!name) io.say('That is not an Instagram username. It is the name in your profile, like robin.travels.');
    else if (bot && name === bot.toLowerCase()) io.say(`@${name} is the bot. Type the account you use yourself.`);
    else if (await io.yes(`        Reels from instagram.com/${name} go on your list. Is that you?`, true)) return name;
  }
  return null;
}

/** Instagram was added after Telegram: person 1 has no Instagram account yet, and the bot would not know them. */
export async function linkOwnerInstagram(io: SetupIo, store: Store, bot: string | null = null): Promise<void> {
  const owner = (await store.listUsers())[0];
  if (!owner || owner.ig_username || owner.igsid) return;
  if ((await store.links()).some((l) => !l.sender_id.includes(':') && l.user_id === owner.id)) return; // "Same person as …" in the inbox
  if (io.check) return io.say(`${owner.name}'s own Instagram account is not known yet (npm run setup asks for it).`);
  const name = await askInstagramName(io, bot);
  if (name && (await store.setInstagramName(owner.id, name))) return io.ok(`reels from @${name} go on ${owner.name}'s list`);
  if (name) io.say(`@${name} already belongs to someone else on the map.`);
  io.say(`You can also do it later: send the bot a reel, press Update in the map, and in the inbox pick "Same person as ${owner.name}".`);
}
