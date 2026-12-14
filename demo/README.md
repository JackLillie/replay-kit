# Demo

A static page that runs the real `replay-kit/web` recorder and the real `replay-kit/ui` dashboards against a store kept in the browser tab. Nothing is sent anywhere.

```bash
npm install
npm run build
npm run build:demo
npx serve demo/dist
```

- `src/sandbox.tsx` is the sample site that gets recorded (a made-up map shop).
- `src/store.ts` stands in for the server: it validates batches with the same schemas and dates events the same way.
- `src/app.tsx` is the page around it. Add `?bare` to the URL to see only what a host app would embed.
- `seed/seed-sessions.json` holds six visits recorded by really using the sample site.

## Regenerating the recordings and README media

The scripts in `scripts/` drive a headless Chromium. They are not part of the package and need two extra tools:

```bash
npm install --no-save playwright-core
npx playwright install chromium-headless-shell
npm run build && npm run build:demo

node demo/scripts/seed.mjs                 # re-record seed/seed-sessions.json, then rebuild the demo
npm run build:demo
node demo/scripts/stills.mjs out/          # desktop and phone screenshots
node demo/scripts/hero.mjs out/            # README clip (needs ffmpeg on PATH or FFMPEG_PATH)
node demo/scripts/social.mjs out/          # 1280x640 social card
node demo/scripts/mcp-sample.mjs           # real inspect_replay output for a demo session
```

The seed script presents the headless browser as an ordinary one, because replay-kit drops visits from automated browsers.
