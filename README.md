# Nodal SR-1 · sand record press

**Sound → sand → record → sound.** A little instrument that lives in your browser.

A song shakes sand on a square plate, 21.5 times a second. Every pattern the plate
makes is saved as a picture and pressed into a record, and the record plays the song
back **from the pictures alone**: no stored audio, no lookup, no pattern recognition.
You can press your own songs, press what's playing in another tab, or make a loop on
the built-in sequencer, press it, and share it.

**Live:** [sr1.sohamshekhar.com](https://sr1.sohamshekhar.com) · **Made by** [Soham Shekhar](https://sohamshekhar.com)

![Nodal SR-1: sand on the plate, press a song into sand](assets/og.png)

## What it does

| Key | | |
|---|---|---|
| **A** | Press | Drop in a song (FLAC, WAV, MP3, AAC). It is engraved into a 16-bit record, played back from the record and measured against the original. |
| **B** | Play | Drop in a Nodal record or song image and it plays, read straight from the pixels. |
| **C** | Listen | Press whatever is playing: a shared browser tab (recorded digitally) or the microphone (recorded raw). Up to 5 minutes. |
| **D** | Demo | A short excerpt of jazz, pressed live. |

With nothing loaded, the plate rings a slow cycle of pure tones on its own, and the
sand walks from one shape to the next.

- **Make**: a 16-step sequencer with drums, bass and eight scale notes, three voices
  (Plate, Keys, Synth), tempo, swing and key. Play it live on the plate, then press it.
  *Copy link* puts the whole pattern in the URL.
- **Deck**: the turning record, the 64 × 64 picture being read, the loudest plate
  shapes, and the measured fidelity.
- **Look**: plate finishes, how the sand is coloured, and knobs for grains, glow,
  bounce, grip and drift.
- **Export**: a picture, an MP4 video of any clip (rendered offline with WebCodecs, a
  few times faster than real time), and the **song image**: one PNG poster that *is*
  the record. Drop it back in and it plays, sample for sample.

Keys: Space play/pause · ← → seek 5 s · I / O set clip in/out · Esc cancels ·
on Home, A–D press the keys.

Every fast video export listens to itself before it saves: it decodes the finished MP4's
sound track and checks its length and level against the clip. If an encoder stalls or the
sound didn't survive, it tries the browser's next H.264 or AAC setup, and only then falls
back to recording in real time. The console logs which stage failed.

## How it works

1. **Plate.** A free square plate rings in shapes (modes) numbered (n, m):
   `cos(nπy)cos(mπx) ± cos(mπy)cos(nπx)`. Higher n² + m² is a higher pitch, as on a
   real thin plate.
2. **Engrave.** The song is cut into windows of 4096 samples every 2048 samples
   (44.1 kHz). Each frequency bin drives one shape, in order of n² + m²; the in-phase
   part goes to the symmetric shape and the quadrature part to the antisymmetric one.
   The plate's height at that instant is saved as a 64 × 64 picture. Treble is boosted
   before and cut after (RIAA-style), which keeps the hiss down.
3. **Press.** The pictures are laid out in rings from the rim inward, like grooves.
4. **Play.** Each picture is projected back onto the plate's shapes. They're
   orthogonal, so each amplitude comes out on its own, and the windows are overlap-added
   back into sound.
5. **Sand.** The grains are a particle simulation driven by the plate's measured
   vibration, so the sand settles on the nodal lines, as it does on a real Chladni plate.
6. **Song image.** A 16-bit RGB PNG. The top 8 bits of each channel are the poster you
   see; the bottom 8 bits of red and green hold the 16-bit record and blue's bottom
   8 bits mark where it sits. Screenshots, JPEGs and social-media copies lose it.

### Measured fidelity (mono, against the CD audio)

| Material | 16-bit record | 8-bit lo-fi pressing |
|---|---|---|
| Tyler, The Creator — Earfquake | 78.1 dB | 37.9 dB |
| AC/DC — Highway to Hell | 68.6 dB | 35.3 dB |
| Demo excerpt (Sidewalk Shade) | 96.2 dB | — |
| A loop from the sequencer (default pattern) | 61.8 dB | — |
| 440 Hz pure tone | 100.5 dB | — |

For scale: cassette is around 55 dB, vinyl around 65 dB, CD 96 dB. It is mono, and
the record is bigger than a FLAC of the same song: this is a physical model, not a
compression format.

## Run it locally

No build step and no dependencies. Browsers only run the background workers over
http, so serve the folder:

```bash
python3 test/serve.py 8765
```

Then open http://localhost:8765. (`test/serve.py` is `http.server` with caching off.)
Any static server works. ALAC (`.m4a` CD rips) only decodes in Safari; elsewhere,
convert first with `ffmpeg -i song.m4a song.flac`.

### Checks

```bash
node test/roundtrip.mjs song.flac out/   # engrave → PNG → read back → SNR (needs ffmpeg)
node test/songimage.mjs song.flac out/ 30   # song image round trip, bit for bit (first 30 s)
```

## Deploy

It is a static site. On Vercel: import the repo, no framework, no build command, output
directory `.`. `vercel.json` sets a few headers (the Permissions-Policy allows the
microphone for this site only, for Listen). `.vercelignore` keeps `test/` and local
music off the server.

For a subdomain such as `sr1.sohamshekhar.com`: add the domain in the Vercel project
(Settings → Domains), then add the `CNAME` record Vercel shows at your DNS provider.

## Project layout

| File | |
|---|---|
| `index.html`, `css/style.css` | the instrument |
| `js/app.js` | interface, audio, listen, sequencer wiring, export |
| `js/codec.js` | plate modes, engraving, playback, record layout, PNG and ZIP |
| `js/sand.js` | the grain simulation and plate rendering |
| `js/jam.js` | the sequencer's patterns, synth voices, share links and offline render |
| `js/worker.js` | heavy steps off the main thread |
| `js/runner.js`, `js/sandworker.js` | sand driven through a song for stills and video |
| `js/studio.js` | export layouts (1:1, 4:5, 9:16; Plate, Record, Spec, Grid) |
| `js/songimage.js` | the playable poster |
| `js/mp4.js` | a small MP4 writer for the WebCodecs output |
| `js/pixfont.js` | the 5 × 7 bitmap font of the readout |
| `js/themes.js` | plate looks and palettes |
| `test/` | dev server, Node round-trip checks, and `og.js` (draws `assets/og.png` from the live plate) |

## Privacy

Everything happens in your browser. Songs, takes and patterns never leave your
machine; there is no server code, no analytics and no tracking.

## Credits and licenses

- Code: [MIT](LICENSE) © 2026 Soham Shekhar.
- Demo music: **“Sidewalk Shade”** by Kevin MacLeod
  ([incompetech.com](https://incompetech.com)), licensed under
  [Creative Commons: By Attribution 3.0](https://creativecommons.org/licenses/by/3.0/).
  `assets/sidewalk-shade.mp3` is a 40-second excerpt (0:18–0:58, with fades) of the
  original from [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Sidewalk_Shade_(ISRC_USUAN1200103).mp3).
  It is not covered by the MIT license.
- Design nods to the hardware of Teenage Engineering. Nodal is not affiliated with them.

Songs you press are your own business: only press music you have the right to use.
