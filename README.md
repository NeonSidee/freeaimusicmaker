# Free AI Music Maker

**Try it: https://freeaimusicmaker.com**

Turn lyrics into full songs with vocals, or make instrumentals and beats, for free. No signup, no credits, no limits.

Songs are made on the visitor's own device, in the browser, with [ACE-Step 1.5](https://github.com/ace-step/ACE-Step-1.5) running on WebGPU. Nothing is uploaded: lyrics and songs never leave the browser, so the site costs nothing to run per song.

- Lyrics to song in 30+ languages, or instrumentals
- Up to 3 minutes, MP3 and WAV download
- Words light up as they are sung
- Works in Chrome and Edge on desktop, and on newer phones
- Site in English, Spanish, Portuguese, French and German

## How it works

The site is static files plus a small stats and admin backend. The model weights download straight from Hugging Face into the visitor's browser, where they are cached.

## Run it on your computer

Needs Node 22 or newer.

```sh
npm install
npm run dev
```

Open http://localhost:5173 in Chrome or Edge. The first song downloads about 6 GB of model files (once).

## Deploys

Pushing to `main` on GitHub (NeonSidee/freeaimusicmaker) deploys automatically: Cloudflare Pages project `freeaimusicmaker-site` builds `npm run build` and serves `dist`.

## Put it online for free (Cloudflare Pages)

Cloudflare Pages serves static sites free with unlimited bandwidth, which is all this site needs.

1. Push this folder to a new GitHub repository.
2. In the Cloudflare dashboard, open Workers & Pages, create a Pages project and connect that repository.
3. Build settings: build command `npm run build`, output directory `dist`. Node 22 is picked up from `.node-version`.
4. Deploy. You get a free `<project>.pages.dev` address straight away.

Every push to the repository redeploys the site.

## Domain

The site lives at https://freeaimusicmaker.com, added as a custom domain on the Cloudflare Pages project.

## How it is built

- `src/engine.worker.ts` runs the model in a Web Worker using `@zeon.net/ace-step-webgpu` (MIT), keeps downloads in Cache Storage, and encodes MP3 with lamejs.
- `src/main.ts` is the page: graphics card check, lyric and sound inputs, progress meter, and the song list.
- `src/history.ts` keeps finished songs in IndexedDB (last 30).
- `src/models.ts` pins the exact model revisions on Hugging Face.

Model choices:
- Standard: ACE-Step 1.5 Turbo 2B, about 6 GB download, 4 GB+ graphics memory.
- High quality: ACE-Step 1.5 XL Turbo 4B, about 10 GB download, 12 GB+ graphics memory.

## Engine speed

The engine package is patched at install time (`patches/`, applied by `patch-package`). The patch keeps the model on the graphics card between steps and songs and replaces the slowest GPU kernels with tiled ones. Measured on an RTX 4090: a one-minute song went from about 200 s to under 4 s, with the same audio for the same seed.

- `src/tier.ts` guesses how much graphics memory is safe to hold from the card's name. A song that runs out of memory retries lighter.
- Every song is checked (GPU validation errors, silent or broken audio). A failed check redoes the song with the original engine and that browser stays on it for a week.
- To test, set `sessionStorage["songgen:tuning"]` to JSON in the browser console, then make a song:
  - `{"reference":true}` uses the original engine
  - `{"tier":"low"}` (or `mid`, `high`, `max`) forces a memory tier
  - `{"fastOff":"attention,vae"}` holds back kernels (`linear`, `attention`, `vae`, `vaeT`, `text`)
  - `{"simulate":"memory"}` or `{"simulate":"check"}` exercises the fallbacks
- Timings for the last song are in `window.__profile` and in a `[timing]` console line.

## Credits and licences

- ACE-Step 1.5 model: MIT.
- ACE-Step WebGPU runtime (zeon-net): MIT.
- lamejs MP3 encoder: LGPL-3.0, loaded as its own unmodified file.
- Fonts: Bricolage Grotesque and Instrument Sans, SIL Open Font License, self-hosted.

## Credits

- [ACE-Step 1.5](https://github.com/ace-step/ACE-Step-1.5) by ACE Studio and StepFun (MIT)
- [@zeon.net/ace-step-webgpu](https://www.npmjs.com/package/@zeon.net/ace-step-webgpu) (MIT)
- Word timing: Whisper large-v3-turbo via transformers.js, voice separation via demucs-web
- Full list in `public/licenses.txt`

## Licence

MIT
