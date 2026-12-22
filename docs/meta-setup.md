# Bot account and Meta app

Clip2Trip reads the DMs of an Instagram account that acts as the bot. To do that it needs a Meta developer app
that uses the *Instagram API with Instagram login*. Both are free. You do this once; it takes about 15 minutes.
Only using Telegram? Then skip this page: [telegram-setup.md](telegram-setup.md).

The Meta dashboard often fails on phones. Use a computer. `npm run setup` shows a short version of these steps
and asks for the values at the end; this page has the details.

## 1. The bot's Instagram account

1. Create a new Instagram account for the bot.
2. Settings → **Account type and tools** → **Switch to professional account** (Creator or Business).
3. Keep the account **public**.

## 2. The Meta app

1. Go to [developers.facebook.com](https://developers.facebook.com) → **My Apps** → **Create app**. Give it a
   name. On **Add use cases** (filter **All**), tick **Manage messaging & content on Instagram**. Skip the
   business portfolio, then finish creating the app.
2. In the dashboard: **Use cases** → **Manage messaging & content on Instagram** → **Customize** →
   **API setup with Instagram login**.
3. Under **Generate access tokens**, click **Add account** and log in as the **bot**. If it says the account
   needs a role: **App roles** → **Roles** → add the bot as **Instagram Tester**. Then accept the invite at
   [instagram.com/accounts/manage_access](https://www.instagram.com/accounts/manage_access/) → **Tester
   invites**, while logged in as the bot, and try again.
4. On the same page, copy the **Instagram app ID** and the **Instagram app secret** (click **Show**). Use these,
   not the Facebook app ID and secret under App settings → Basic.
5. **Set up Instagram business login** → **Business login settings** → **OAuth redirect URIs**: add
   `https://localhost/` and save (setup suggests it). The page never has to load: after logging in the browser
   shows an error page, you copy its address from the address bar, and the login code is read from it. If Meta
   refuses that address, any https address works.

## 3. Into `.env`

Create a file named `.env` in the Clip2Trip folder (git ignores it; see `.env.example`):

```
IG_APP_ID=<Instagram app ID>
IG_APP_SECRET=<Instagram app secret>
IG_REDIRECT_URI=<the redirect address from step 2.5, exactly as entered>
```

Next: [local-app.md](local-app.md) (`npm run ig-login` and the rest).

## Good to know

- The people who send reels **don't need a role** on the Meta app. Their DMs to the bot can be read as long as
  the bot account is connected (step 2.3). This was tested with Standard Access, without App Review.
- The bot asks for the link when someone shares a post. Sending that reply uses the
  `instagram_business_manage_messages` permission, which the login in `npm run ig-login` asks for.
- The 60-day login token is renewed by the app when it has fewer than 50 days left. If it does expire, run
  `npm run ig-login` again.
