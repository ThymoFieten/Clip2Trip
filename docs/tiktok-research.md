# TikTok: can friends DM a TikTok to the bot?

Researched 2026-12-16. Question: is there an official, free way for a self-hosted app to read the DMs a TikTok
account receives, the same way the app reads the Instagram bot's DMs through the Instagram Conversations API?

## Verdict

**No, not for this project.** TikTok has exactly one official API for direct messages, the **Business Messaging
API**, and it is closed to us in three ways. Any one of them is enough to rule it out:

1. **Region.** TikTok says it is not available for accounts registered in the EEA, Switzerland or the UK. The bot
   account would be Dutch. Several messaging vendors also list the US (and one lists India) as unsupported. US
   accounts need an extra US data security review and the USDS addendum.
2. **Account level.** Only TikTok accounts with *Advanced Access* or a *Verified Business Account* (VBA) can be used.
   A plain or free business account is not enough. Vendors report that since April 2026 messaging stops working on
   accounts without Advanced Access.
3. **App review.** You need an approved TikTok for Business developer app, then an intake form (TikTok starts
   reviewing "within 10 working days"), then a data security and privacy questionnaire (DSPR DDQ). It is built for
   companies that sell customer-service tools (respond.io, Wati, Infobip, SleekFlow, Chatwoot), not for one person's
   hobby bot. That is the same wall Instagram's Business Discovery hit (App Review plus Business Verification).

Even with access it would be a poor fit. It works through webhooks, so it needs a public HTTPS callback URL. The
local app has no always-on server: it pulls on Update. The vendors' docs also say the API currently supports text,
image and post-share messages only. Nothing says a shared TikTok video arrives as a link we could download.

No other official TikTok API reads DMs:

| API | What it does | DMs? |
|---|---|---|
| Login Kit + Display API | sign in with TikTok; read *your own* profile and videos | no |
| Content Posting API | post videos to an account | no (TikTok says DMs are not exposed) |
| Research API | public content for approved academic researchers (US/EEA universities) | no |
| Data Portability API | a user's own data export, after consent and separate approval | a one-off export of the user's own messages, not a live inbox |
| Business Messaging API | business inbox: receive and reply, 48 h window after the person writes | yes, but see the three walls above |

**Ruled out, like the Instagram work:** unofficial DM clients and scraping the TikTok web inbox with a logged-in
session. Both break TikTok's terms, need the bot's password in the app, and get accounts flagged or banned. Paid
"TikTok DM API" services are either resellers of the Business Messaging API (same region rule, plus a subscription)
or browser automation (same ban risk).

## What we built instead: paste the TikTok link into the Instagram bot chat

The flow most like "share from the app, done":

1. In TikTok: **Share → Copy link**.
2. In Instagram: open the chat with the bot, paste, send (a note can go before or after the link).
3. On the next **Update** it goes through the same steps as an Instagram reel: yt-dlp downloads it, ffmpeg takes
   1 frame per second, and the caption and optional voiceover transcript are stored. **Process** then has Claude
   name the places and the pins appear. The card says "Open video in TikTok".

Most of this already existed: `lib/local/links.ts` recognised TikTok links and `reels.source` stored the platform.
What was missing:

- `www.tiktok.com/t/<code>/` share links and `/@user/photo/<id>` carousels were not recognised. They ended up in
  the note and were never downloaded.
- The map threw away every link that was not an instagram.com reel or post (`igLink` in map.html). A TikTok row had
  no "Open" button and no "Download again".
- `load_map` did not send `source`, so the card could not say where the reel came from. The map now names the
  platform on the card ("Open video in TikTok", "Open short in YouTube") and in the "blocked the download" notice,
  and tells Claude which platform the text comes from.

No schema change was needed: the `source` column was there from the start. A TikTok keeps `kind = 'ig_reel'` (or
`ig_post` for a photo carousel), because `kind` describes the shape (video or post) and the queries filter on it.
The platform is in `source`.

### Tested (2026-12-16, yt-dlp 2026.12.06, Windows)

- `https://www.tiktok.com/@scout2015/video/6718335390845095173` (a public video, also yt-dlp's own test video), run
  through `fetchMedia`: via yt-dlp, 10 frames for 10 s, the full caption, no warnings.
- The same video as `https://www.tiktok.com/@_/video/<id>`, the form the app stores when the user name is missing:
  same result.
- yt-dlp's `vm.tiktok` extractor follows `vm.tiktok.com/…` and `tiktok.com/t/…` short links. The two codes tried
  were made up or old and redirected to the TikTok home page ("Unsupported URL: https://www.tiktok.com/?_r=1").
  **Live `vm.tiktok.com` links work** (2026-12-19, shared from a phone to a real Telegram bot). `tiktok.com/t/…` is
  not tried live.
- TikTok **photo posts**: yt-dlp says "Unsupported URL" for `/photo/<id>`, and finds only the music on `/video/<id>`.
  That `/video/<id>` page does list all slides and the whole caption in its page data, without a login, so
  `lib/local/tiktok.ts` reads them there (tried 2026-12-19 on a real 9-slide post). If TikTok changes that page, the
  app falls back to the cover image and a generic caption from the preview tags.

### Not tested

- **TikTok's share sheet straight into Instagram Direct** (no Copy link step). It is unknown what the Instagram API
  returns for that message: text with the link (works), a `shares` entry (works), or an empty message like a shared
  Instagram post. If it comes back empty, the bot answers with its "I can't open shared posts … send me the link"
  reply, which is at least the right advice. Test: share a TikTok from the TikTok app → Instagram → the bot, then
  press Update.
- A short link and the full link of the same video make two reel rows if both are sent. Reels are deduped per
  message, not per video, and the place merge already shows such a place once.

## Other channels

**Update 2026-12-19: the Telegram bot is built** ([telegram-setup.md](telegram-setup.md)). Setup asks whether people use
Instagram, Telegram or both. The comparison below is why it was Telegram.

A second channel with a real bot API would make sharing from TikTok one tap (TikTok's share sheet shows the installed
messengers, Telegram and WhatsApp among them), without the Copy link step:

| Channel | Free? | Works in the EEA? | What it would take |
|---|---|---|---|
| **Telegram bot** (Bot API) | yes, no review, no business account | yes | a bot from @BotFather (one token in `.env`); `getUpdates` long polling fits the pull-on-Update model, so no public URL; map Telegram user ids to `users` (a join flow like the Instagram one); a setup step; a poller next to `pollOnce` |
| WhatsApp Cloud API | free tier for replies, but needs a Meta business, a phone number for the bot and webhooks | yes | public HTTPS webhook (no always-on server here), business verification for real use. Not a fit |
| Instagram bot (today) | yes | yes | nothing: paste the link |

Telegram is the only free channel here with a real bot API that works in the EEA and needs no review. The price: every
friend needs Telegram, and Telegram deletes messages the app hasn't picked up within 24 hours.

## Sources

- TikTok API for Business, [Access to Business Messaging API](https://business-api.tiktok.com/portal/docs/access-to-business-messaging-api/v1.3):
  intake form, DSPR review, no EEA/Switzerland/UK, US extra review, Advanced Access or VBA only.
- TikTok API for Business, [Business Messaging API overview](https://business-api.tiktok.com/portal/docs/business-messaging-api/v1.3)
  and [API reference](https://business-api.tiktok.com/portal/docs/business-messaging/v1.3).
- TikTok for Developers, [Data Portability API](https://developers.tiktok.com/docs/en/data-portability-api-get-started)
  and [getting started FAQ](https://developers.tiktok.com/docs/en/getting-started-faq).
- Vendor docs on the same API (regions, Advanced Access, 48 h window, supported message types):
  [Chatwoot](https://developers.chatwoot.com/self-hosted/configuration/features/integrations/tiktok),
  [respond.io](https://respond.io/integrations/tiktok-business-messaging),
  [Wati](https://support.wati.io/en/articles/15701340-how-to-connect-and-manage-tiktok-messages-dms-in-wati),
  [SleekFlow](https://help.sleekflow.io/en_US/tiktok-business-messaging/connecting-tiktok-business-messaging-to-sleekflow),
  [Infobip](https://www.infobip.com/docs/tiktok/api.md).
- No DM endpoint in the Content Posting or Display APIs:
  [UnifyPort](https://www.unifyport.ai/blog/tiktok-no-dm-api-receive-messages/),
  [Zernio](https://zernio.com/blog/tiktok-developer-api).
