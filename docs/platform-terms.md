# Instagram, TikTok and YouTube: what you should know

Clip2Trip is a personal tool, not affiliated with or endorsed by Meta, TikTok, Google or Telegram. This page is not legal advice.

**Messages** come in through the official APIs of Instagram and Telegram, with your own bot account and your own app.

**Videos and captions do not.** Those APIs don't hand over the video behind a shared link. So for each link someone sends you, your
computer opens the public page, without logging in, and [yt-dlp](https://github.com/yt-dlp/yt-dlp) downloads the video. The terms of
[Instagram](https://help.instagram.com/581066165581870), [TikTok](https://www.tiktok.com/legal/terms-of-service) and
[YouTube](https://www.youtube.com/t/terms) restrict automated access and downloading. Whether that is acceptable for your use is your own
decision, and a platform can block it at any time.

What the app does to keep this small:

- It only opens links that you, or people you let in, sent to your bot. It doesn't search, crawl or follow accounts.
- It never logs in to fetch a video, and it says who it is when it reads a page's preview.
- The video is deleted right after the still frames are taken. The frames are deleted once the reel is on the map or skipped, and kept only
  while a reel still waits.
- The map links back to the original post, so the maker keeps the view.

Please keep it that way: use it for your own trips, and don't republish other people's videos with it.

**Your friends' data.** Names, notes and reels of the people on your map are stored on your computer, and the reels are read by the AI model
you chose. What each provider does with that is in [ai-providers.md](ai-providers.md). Tell people before they join.
