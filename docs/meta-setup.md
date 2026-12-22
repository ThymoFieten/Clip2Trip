# Bot account and Meta app

Clip2Trip reads the messages of an Instagram account that acts as the bot. Meta allows that through a Facebook Page
linked to that account and a free developer app. You do this once; it takes about 20 minutes, on a computer.
Only using Telegram? Then skip this page: [telegram-setup.md](telegram-setup.md).
Want an AI agent to do most of the clicking? Give it [agent-setup.md](agent-setup.md).

You need your own Facebook account. The people who send reels need nothing: no invite, no role in the app. You don't have
to publish the app, pass App Review or have a privacy page.

Start `npm run setup` and keep it open next to this page. For Instagram it only asks for the token from step 4.

## 1. The bot's Instagram account

Do this in the Instagram app on a phone; the last setting isn't on the website.

1. Create a new Instagram account for the bot. Keep it **public**.
2. Settings → **Account type and tools** → **Switch to professional account**. Creator or Business, both work.
3. Settings → **Messages and story replies** → **Message controls** (called **Message requests** in some versions). Check two
   things there:
   - Under **Connected tools**, turn on **Allow access to messages**. Without it no app can read them.
   - Under **Who can send you message requests**, pick **Everyone**. Otherwise your friends can't reach the bot.

   <img src="images/meta/messages.jpg" alt="Instagram on a phone, in Dutch: Allow access to messages is on, and Everyone can send message requests" width="320">

   (The picture is from a phone in Dutch; the order is the same.)

## 2. A Facebook Page, linked to the bot

From here on, use a computer.

1. Create a Page at [facebook.com/pages/create](https://www.facebook.com/pages/create), with your own Facebook account. Fill in
   a name and a category and click **Create Page**. Nobody has to see it, so skip the rest.
2. Open [Meta Business settings → Pages](https://business.facebook.com/latest/settings/pages). At the top, pick the business
   portfolio of the bot (Instagram makes one for a professional account). Is your new Page not in the list? Click **Add**.
3. Click the Page, then **Connect assets** → **Instagram account**, and log in as the bot.
4. Open the tab **Connected assets**. The bot's Instagram account should be there:

   <img src="images/meta/page-link.jpg" alt="A Page with the button Connect assets marked; its Connected assets tab shows one Instagram account" width="560">

## 3. The Meta app

1. Go to [developers.facebook.com/apps](https://developers.facebook.com/apps) → **Create app**. The first time, Meta asks you to
   register as a developer; that is free.
2. **App details:** give it any name, such as "My travel bot".

   ![Create an app, first page: the app name](images/meta/app-name.jpg)
3. **Use cases:** pick the filter **Business messaging** and tick **Manage messaging & content on Instagram**.

   ![Create an app, second page: Manage messaging & content on Instagram is ticked](images/meta/use-case.jpg)
4. **Business:** pick the same business portfolio as in step 2, not "I don't want to connect a business portfolio yet".

   ![Create an app, third page: the business portfolio is picked](images/meta/portfolio.jpg)
5. Click **Next** until the overview, then **Create app**. You don't have to publish it.
6. In the app, open **Use cases** on the left and click **Customize**.

   ![The Use cases page with the Customize button marked](images/meta/customize.jpg)
7. Click **API setup with Facebook login**. Meta recommends **Unified login** there. Don't use it: shared reels arrive empty.

   ![The menu with API setup with Facebook login marked](images/meta/facebook-login.jpg)
8. Scroll down to **Send messages on Instagram** and click **Add required messaging permissions**.

   <img src="images/meta/permissions.jpg" alt="The five messaging permissions and the button that adds them" width="480">

## 4. The token

A token is the bot's login. Treat it like a password: paste it only into Meta's own pages and into setup, never into a chat.

1. Open the [Graph API Explorer](https://developers.facebook.com/tools/explorer). On the right, under **Meta App**, pick your app.

   <img src="images/meta/explorer-app.jpg" alt="Graph API Explorer: the Meta App list is marked" width="340">
2. Under **Permissions**, open **Add a Permission** and click these five names. The list moves after each click, so look again
   every time.

   `instagram_basic`, `instagram_manage_messages`, `pages_show_list`, `pages_read_engagement`, `business_management`

   <img src="images/meta/explorer-list.jpg" alt="The permission list with three of the five ticked" width="320">

   When you are done, it should look like this:

   <img src="images/meta/explorer.jpg" alt="Graph API Explorer with all five permissions picked" width="300">
3. Scroll up and click **Generate Access Token**. A window opens:
   - Continue with **your own Facebook account**, not as the bot.
   - **Pages:** choose current Pages only, and tick the bot's Page.
   - **Businesses:** tick the bot's business portfolio.
   - **Instagram accounts:** tick the bot's account. Then **Save**.
4. Click the copy button next to the token.

   <img src="images/meta/explorer-token.jpg" alt="Generate Access Token and the copy button next to the token are marked" width="360">
5. This token works for a few hours only, so extend it. Paste it into the
   [Access Token Debugger](https://developers.facebook.com/tools/debug/accesstoken) and click **Debug**.

   ![Access Token Debugger with the field for the token marked](images/meta/debugger.jpg)
6. Scroll to the bottom and click **Extend Access Token**. Meta may ask for your Facebook password. Copy the **new** token that
   appears.
7. Paste it into setup and press Enter. Nothing shows while you paste. Setup checks it, says what is wrong if something is, and
   saves only the login of the bot's Page.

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
| the Page has no Instagram account linked | steps 2.3 and 2.4; also tick the Instagram account when Facebook asks what to share |
| this token stops within hours | you pasted the first token; extend it (steps 4.5 and 4.6) |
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
