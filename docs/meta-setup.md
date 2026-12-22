# Bot account and Meta app

Clip2Trip reads the messages of an Instagram account that acts as the bot. Meta allows that through a Facebook Page
linked to that account and a free developer app. You do this once; it takes about 20 minutes, on a computer.
Only using Telegram? Then skip this page: [telegram-setup.md](telegram-setup.md).
Want an AI agent to do most of the clicking? Give it [agent-setup.md](agent-setup.md).

You need your own Facebook account. The people who send reels need nothing: no invite, no role in the app. You don't have
to publish the app, pass App Review or have a privacy page.

Start `npm run setup` and keep it open next to this page. For Instagram it only asks for the token from step 4.

## 1. The bot's Instagram account

1. Create a new Instagram account for the bot. Keep it **public**.
2. Settings → **Account type and tools** → **Switch to professional account** (Creator or Business).
3. Settings → **Messages and story replies** → **Message controls** → **Connected tools** → turn on
   **Allow access to messages**.

## 2. A Facebook Page, linked to the bot

1. Create a Page at [facebook.com/pages/create](https://www.facebook.com/pages/create). A name and a category are enough;
   nobody has to see it.
2. Open [Meta Business settings](https://business.facebook.com/latest/settings) → **Accounts** → **Pages**. Pick the
   business portfolio of the bot at the top, and add the Page if it isn't listed.
3. Open the Page → **Connect assets** → link the bot's Instagram account. Under **Connected assets** you should then see it:

   ![The Page's Connected assets tab, showing one linked Instagram account](images/meta/page-link.jpg)

## 3. The Meta app

1. Go to [developers.facebook.com/apps](https://developers.facebook.com/apps) → **Create app** and give it a name.
2. On **Use cases**, pick the filter **Business messaging** and tick **Manage messaging & content on Instagram**.

   ![Add use cases: Manage messaging & content on Instagram is ticked](images/meta/use-case.jpg)
3. On **Business**, choose the same business portfolio as the Page. Finish creating the app.
4. In the app: **Use cases** → **Customize** → **API setup with Facebook login** → **Add required messaging permissions**.

   ![The five messaging permissions and the button that adds them](images/meta/permissions.jpg)

Meta recommends **API setup with Unified login** on that page. Don't use it: shared reels arrive empty with it.

## 4. The token

A token is the bot's login. Treat it like a password: paste it only into Meta's own pages and into setup, never into a chat.

1. Open the [Graph API Explorer](https://developers.facebook.com/tools/explorer). Under **Meta App**, pick your app. Under
   **Add a Permission**, pick these five: `instagram_basic`, `instagram_manage_messages`, `pages_show_list`,
   `pages_read_engagement`, `business_management`

   ![Graph API Explorer with the app and five permissions picked](images/meta/explorer.jpg)
2. Click **Generate Access Token** and continue with **your own Facebook account**, not as the bot. Share only the bot's
   Page, its Instagram account and its business portfolio.
3. Copy the token with the copy button. It works for a few hours only, so extend it: paste it into the
   [Access Token Debugger](https://developers.facebook.com/tools/debug/accesstoken), click **Debug**, then
   **Extend Access Token** at the bottom.
4. Copy the **new** token and paste it into setup. Nothing shows while you paste. Setup checks it, says what is wrong if
   something is, and saves only the login of the bot's Page.

## Good to know

- **Renew every 90 days.** The login has no end date, but Meta sets a date about 90 days ahead for "data access". We don't
  know if reading stops then, so the map warns you two weeks before. Do step 4 again with `npm run ig-login`.
- **Shared posts arrive empty.** The bot then asks for the link of the post.
- **Take the access away** at any time: Facebook → Settings → **Business integrations** → your app → **Remove**.

## If it doesn't work

| Setup says | Do this |
|---|---|
| not a whole Meta token | use the copy button and paste once |
| this token lacks … | pick all five permissions, generate again, extend again |
| no Facebook Page came with this token | generate again and tick the bot's Page |
| the Page has no Instagram account linked | step 2.3; also tick the Instagram account when Facebook asks what to share |
| this token stops within hours | you pasted the first token; extend it (step 4.3) |
| Instagram does not let apps read the messages | step 1.3 |

## An older Meta app

Meta apps from before 2026 can have a page **API setup with Instagram login**. That login keeps working, and a bot that uses
it needs no change. Don't switch a running bot to the new login: Instagram numbers its messages differently there, so old
reels could come in twice.

To set up with such an app, first put the **Instagram app ID** from that page in `.env` as `IG_APP_ID`. Then
`npm run setup` asks for:

1. The **Instagram app secret** from the same page (not the Facebook one).
2. A redirect address. Add `https://localhost/` under **Business login settings** → **OAuth redirect URIs**. The page never
   has to load.
3. A login as the **bot**: open the link setup shows, press Allow and paste the address you land on.

If Meta says the bot needs a role: **App roles** → **Roles** → add it as **Instagram Tester**, and accept at
[instagram.com/accounts/manage_access](https://www.instagram.com/accounts/manage_access/) while logged in as the bot. This
login lasts 60 days, and the app renews it by itself.
