# Contributing

Bug reports, fixes and small improvements are welcome. For anything bigger, open an issue first, so we can agree on it before you
spend an evening on it.

## Running it

You need Node.js 22 or newer.

```
npm install
npm run try
```

`npm run try` opens a separate test map with public sample reels. It never touches a real map or bot.

## Before you open a pull request

```
npm run typecheck
npm test
npm run test:e2e
```

- `test:e2e` clicks through the whole app in your installed Chrome or Edge, with fake messages, places and AI. It needs no keys.
- The map's rules in `artifact/src/` are copied into `artifact/map.html`. Change them in `artifact/src/`, then run `npm run build-page`.
- Changed a prompt? `npm run try plan` scores the trip planner on sample trips ([results so far](docs/planning-benchmark/README.md)).
- Add a test for what you fixed.

## What fits

- Everything runs on the user's own computer. There is no server, and none is planned.
- No provider that costs money may be required.
- One owner per map. Comments, votes and likes between friends are left out on purpose.

## Reporting a bug

Say what you did, what you expected and what happened, and which AI model and bot (Instagram or Telegram) you use. **Never paste your
`.env` file, a token or your friends' messages.** For a security problem, don't open a public issue: use **Report a vulnerability** in the
repository's Security tab.
