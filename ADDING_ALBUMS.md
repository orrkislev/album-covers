# Adding albums — runbook

How to add one or more album covers to the game. Steps 1, 3, 5–7 are for the **Claude Code
agent** to perform; steps 2 and 4 just run scripts. Do them in order, one album at a time
(or a small batch), and stop if a gate fails.

## Pipeline at a glance
```
pick (ALBUMS.md) → add to albums.json → pnpm fetch → pnpm process (Gemini) → agent QC → metadata + ALBUMS.md
```

---

## 1. Pick an album
Choose a row from [`ALBUMS.md`](ALBUMS.md) that is **not yet ✅**, applying these rules:

- **Recognizable cover.** Prefer albums whose artwork is iconic / guessable, not generic.
- **Spread the catalog.** Favor a decade/genre the game is thin on (count the ✅ per decade
  in ALBUMS.md). Don't pile more onto an already well-covered artist.
- **Skip `?`-flagged rows** unless you can confirm the exact title/year first — they're
  uncertain and will likely miss the Deezer match.
- **Findable on Deezer.** The cover comes from Deezer via an **exact Hebrew title match**
  (`album_he`, normalized). If you doubt it exists there, pick another.

## 2. Add it to `albums.json`
Append an object (the array is the candidate list `pnpm fetch` reads). Schema:

```json
{
  "id": "artist-album-slug",
  "artist_he": "שם האמן",
  "album_he": "שם האלבום",
  "year": 1980,
  "search_term": "שם האמן שם האלבום"
}
```
- `id`: unique ascii kebab-case (used for filenames). Don't reuse an existing id.
- `album_he`: must match Deezer's spelling of the title — this is what the matcher compares.
- `year`: the curated/original year (Deezer's date reflects remasters; we keep ours).
- `verified` / `source` are written by the fetch step — don't set them by hand.

## 3. Fetch the cover — `pnpm fetch`
Re-checks **every** album (idempotent, ~120ms each) and downloads exact matches to
`images/original/<id>.jpg`, writing `verified` + `source` back to `albums.json`.
fix album_he, artist_he, or year if the fetch fails. The log prints what Deezer returned for each album, so you can see if the spelling is off. If it fails, fix the spelling and re-run. If it succeeds, the cover is now in `images/original/<id>.jpg`.

The fetcher verifies the **artist** (via Deezer artist IDs, script-independent) before
accepting a title match, so a same-title album by the wrong artist won't slip through. If
Deezer has no match it falls back to the **iTunes Search API** (free, no auth) and tags the
hit `[iTunes]` in the log. A cover can still be wrong (live album, tribute, compilation) —
eyeball any match flagged in the log before trusting it.

**Gate:** read the fetch summary. The new id must be `ok`. If it's `MISS`, the matcher found
no exact-title album on Deezer *or* iTunes — the log prints what Deezer *did* return
(`saw: …`). **Diagnose every MISS before moving on**, in this order:

1. **Wrong / misspelled name?** Compare your `album_he` and `artist_he` against the `saw:`
   line and what you know. If the real album exists under a different spelling (e.g. Deezer
   shows `קראוז שמואל`, you wrote `שמוליק`), fix `album_he`/`artist_he`/`search_term` and
   re-run `pnpm fetch`. The album may now resolve.
2. **Real album, just absent from both catalogs?** Some genuine 80s–90s and very recent
   titles simply aren't on Deezer/iTunes. Drop the entry from `albums.json` (and any image),
   pick another — but **leave its row in `ALBUMS.md`** (it's real, just unavailable here).
3. **Not a real album (AI hallucination)?** If you can't confirm the album actually exists
   under any spelling, it's a fabricated title. **Remove it from every list** — delete its
   `albums.json` entry *and* its row in `ALBUMS.md` so it's never picked again.

Confirm `images/original/<id>.jpg` exists for every `ok` id before continuing.

## 4. Remove the text — `pnpm process` (Gemini Nano Banana 2)
Sends each verified cover to Gemini (`gemini-3-pro-image-preview`, prompt in
[`scripts/remove-text.mjs`](scripts/remove-text.mjs)) and writes the cleaned result to
`images/processed/<id>.png`, then rebuilds [`data/metadata.json`](data/metadata.json).

- Plain `pnpm process` skips ids already processed, so it only does the new one(s).
- To (re)process specific ids and **overwrite**: `node scripts/remove-text.mjs <id> [<id> …]`.

## 5. Agent QC — compare processed vs. original
**Read both images** and judge the result against the source:

- `images/original/<id>.jpg` (with text)
- `images/processed/<id>.png` (text removed)

Pass only if **all** hold:
1. **No text remnants** — no artist name, album title, printed words, **and no
   stylized/handwritten signatures or logos** (including a logo printed on clothing/objects).
2. **Artwork intact** — faces, figures, objects, illustration, composition and colors match
   the original; nothing important was erased or distorted.
3. **Clean inpainting** — cleared areas blend naturally (matching texture/lighting); no
   smears, ghost lettering, blur patches, or obvious artifacts.

**If it fails:** force-reprocess that id — `node scripts/remove-text.mjs <id>` — and QC again.
Gemini is non-deterministic, so a second pass often fixes leftover signatures/logos. After
~2–3 failed passes, drop the album (remove its `albums.json` entry and the
`images/original|processed/<id>.*` files) and pick a different one. **Never ship a cover with
visible text.**

## 6. Confirm it's in the game
`data/metadata.json` is regenerated by step 4 — verify the new id is present with
`artist`, `album`, `year`, `image`, and a non-null `deezerId` (enables the audio hint).
The gallery picks it up on reload; no front-end changes needed.

## 7. Bookkeeping — mark it in `ALBUMS.md`
- Set the album's **In game** cell to ✅.
- Bump the **In game** count in the header line (`In game: N · Catalogued: …`).

---

### Notes
- `.env` must hold `GEMINI_API_KEY` for step 4 (already gitignored).
- Years/titles in ALBUMS.md are from memory; verify before adding, since the fetch match is
  strict on the title.
- Batching is fine: add several entries, run fetch+process once, then QC each id individually.
