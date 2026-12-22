# Telegram bot

People can send places to Clip2Trip through a Telegram bot, instead of or next to the Instagram one. It is free and
needs no Meta account, no business account and no review. You do this once; it takes a few minutes.

## 1. Make the bot

1. In Telegram, open a chat with [@BotFather](https://t.me/BotFather) (the one with the blue tick) and send `/newbot`.
2. Give it a name, then a username that ends in `bot`. The username is what your friends look for.
3. BotFather answers with a **token** (`123456789:AAF…`). Whoever has it can read the bot's messages and write as the
   bot, so don't share it. If it leaks, send BotFather `/revoke` and run the setup again with the new one.

Use a bot of its own: only one program at a time can read a Telegram bot.

## 2. Tell Clip2Trip

Run `npm run setup` in the Clip2Trip folder. (Adding Telegram later? `npm run setup -- --channels`.)

1. Pick **Telegram**, or **Instagram + Telegram**. With Telegram only, setup skips the Meta app and the Instagram
   login.
2. Paste the token. Setup checks it with Telegram, asks again when it is wrong, and writes it to `.env` (`TELEGRAM_BOT_TOKEN`; your choice is in
   `CLIP2TRIP_CHANNELS`). It shows up nowhere else: not in the logs, the map or the problem report.
3. Open the link setup shows and press **Start**. That link carries a one-time code, so setup knows which Telegram
   account is yours and connects it to your list. The button only works where Telegram is installed. Otherwise open the
   bot on your phone and send it the `/start <code>` line setup shows. The bot does not answer; press Enter in setup.

The server reads `.env` again at every Update, so a server that already knows Telegram needs no restart.

## 3. Friends

Send them `https://t.me/<your bot>` (**Invite someone** in the map's inbox copies it with a short message). They press **Start** and send something; the bot asks their first name. In the
map's inbox, **Want to join** then shows them:

- **Someone new** → Accept puts them on the map with their own list.
- **Same person as …** → Accept connects this Telegram account to someone already on the map, so their Instagram and
  Telegram messages land in one list. Clip2Trip never does this by itself, also not when the names match: two people
  can have the same name.
- **Ignore** keeps them out and deletes what they sent.

What someone sends before you accept them is kept (at most 50 messages per person, 30 days) and comes in with the
next Update after Accept.

## What to send

| They send | What happens |
|---|---|
| A link to an Instagram reel or post, a TikTok (also `vm.tiktok.com` and `tiktok.com/t/…`) or a YouTube Short | frames, caption, pins, the same as a reel sent on Instagram |
| A text within 3 minutes of a link, or in the same message | that reel's note |
| A forwarded message with a link | counts for the person who forwarded it |
| A photo, video or file without a link | the bot asks for the link |
| Stickers and commands (`/start`) | nothing |

From a phone: **Share** in Instagram, TikTok or YouTube, then pick Telegram and the bot. Or copy the link and paste it.

Only private chats with the bot are read, not groups.

## Messages can get lost after 24 hours

**Telegram keeps unread bot messages for 24 hours and then deletes them.** A bot can't look back in a chat, so they
are gone for good. The messages stay visible in your friend's own chat, so they can send them again.

Clip2Trip picks up Telegram messages when it starts, every 15 minutes while it runs, and on every Update. So: open the Claude app at
least once a day while people are sending. With another AI model than Claude, keep `npm start` running (setup can start it with Windows). If there was a gap of more than 24
hours, the next Update says so, with the dates, and the map's Settings → Map status lists it too.

Instagram is more forgiving here: messages stay readable, however long the computer was off (Meta promises only the
newest 20 per chat; in our test all 77 in a chat could be read).

## When something is wrong

| Message | What to do |
|---|---|
| "Telegram does not accept the bot token" | The token was revoked or mistyped. Run `npm run setup` and paste the new one. |
| "Another program is reading this Telegram bot" | Something else uses the same token. Give Clip2Trip its own bot. |
| The bot is connected to another service (a webhook) | `npm run setup` offers to disconnect it. |
| "Telegram was skipped: …" after an Update | Instagram still came in. The rest of the message says what Telegram answered. |

To stop using Telegram, run `npm run setup -- --channels` and pick Instagram. Places that came in stay on the map.
