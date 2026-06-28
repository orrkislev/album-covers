// Download album covers from the free Deezer API (no auth, generous rate limit,
// serves 1000px cover_xl). Strict title match so each cover matches its quiz label;
// prefers original editions over remaster/live. Curated release years are kept
// (Deezer's release_date reflects remaster years). Writes verified flags for the
// metadata step. Run: node scripts/fetch-covers.mjs [--force]
import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "images", "original");
await mkdir(outDir, { recursive: true });
const albums = JSON.parse(await readFile(join(root, "albums.json"), "utf8"));

const FINALS = { "ך": "כ", "ם": "מ", "ן": "נ", "ף": "פ", "ץ": "צ" };
const SEARCH_LIMIT = 50;
const SYNC_YEAR_FROM_DEEZER = process.env.SYNC_YEAR_FROM_DEEZER === "1";
const FORCE = process.argv.includes("--force");
// Strip edition suffixes, niqqud, punctuation; fold final letters → bare key.
function key(s) {
  return (s || "")
    .replace(/\([^)]*\)/g, " ")        // (Remastered 2025)
    .replace(/\s[-–]\s.*$/, " ")        // " - 2003", " - Live"
    .replace(/[֑-ׇ]/g, "")
    .split("").map((c) => FINALS[c] || c).join("")
    .replace(/[^א-ת0-9a-z]/gi, "")
    .toLowerCase();
}
const EDITION = /remaster|live|deluxe|הופעה|רמיקס|remix|version|מהדורה|anniversary/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fileExists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function diceSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const bigrams = (s) => {
    if (s.length < 2) return [s];
    const out = [];
    for (let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2));
    return out;
  };
  const a2 = bigrams(a);
  const b2 = bigrams(b);
  const counts = new Map();
  for (const g of a2) counts.set(g, (counts.get(g) || 0) + 1);
  let overlap = 0;
  for (const g of b2) {
    const c = counts.get(g) || 0;
    if (c > 0) {
      overlap++;
      counts.set(g, c - 1);
    }
  }
  return (2 * overlap) / (a2.length + b2.length);
}

function scoreCandidate(hit, wantTitle, wantArtist, wantYear) {
  const title = key(hit.title);
  const artist = key(hit.artist?.name);
  const titleSim = diceSimilarity(title, wantTitle);
  const artistSim = diceSimilarity(artist, wantArtist);
  let score = 0;

  if (title === wantTitle) score += 120;
  else {
    score += Math.round(titleSim * 80);
    if (title.includes(wantTitle) || wantTitle.includes(title)) score += 20;
  }

  if (artist === wantArtist) score += 60;
  else score += Math.round(artistSim * 40);

  const relYear = Number((hit.release_date || "").slice(0, 4));
  if (Number.isFinite(relYear) && Number.isFinite(wantYear)) {
    score += Math.max(0, 20 - Math.min(20, Math.abs(relYear - wantYear) * 5));
  }

  if (EDITION.test(hit.title || "")) score -= 15;
  return { score, titleSim, artistSim, title, artist, relYear };
}

const sameScript = (x, y) => /[א-ת]/.test(x) === /[א-ת]/.test(y);
// Plausible same-artist check. Cross-script (Hebrew vs Latin) can't be compared
// by string here — callers fall back to Deezer artist IDs for those.
function artistMatches(deezerName, wantArtist) {
  const da = key(deezerName);
  if (!da || !wantArtist) return false;
  if (da === wantArtist || da.includes(wantArtist) || wantArtist.includes(da)) return true;
  if (!sameScript(da, wantArtist)) return false;
  return diceSimilarity(da, wantArtist) >= 0.5;
}

// Resolve the wanted artist to Deezer artist id(s). IDs are script-independent,
// so this is what lets us reject a same-title album by the *wrong* artist
// (e.g. Zehava Ben's "הפרח בגני" when we want Zohar Argov's).
async function deezerArtistIds(name) {
  try {
    const r = await fetch("https://api.deezer.com/search/artist?limit=5&q=" + encodeURIComponent(name));
    const data = (await r.json()).data || [];
    const want = key(name);
    const ids = new Set();
    // Trust Deezer's #1 ranked artist for the name; add others only on a name match.
    data.forEach((ar, i) => { if (i === 0 || artistMatches(ar.name, want)) ids.add(ar.id); });
    return ids;
  } catch { return new Set(); }
}

// Look for the exact title inside the resolved artist's own catalog.
async function albumFromArtistCatalog(artistIds, want) {
  for (const id of artistIds) {
    try {
      const r = await fetch(`https://api.deezer.com/artist/${id}/albums?limit=100`);
      const data = (await r.json()).data || [];
      const hits = data.filter((d) => key(d.title) === want && d.cover_xl);
      const hit = hits.find((d) => !EDITION.test(d.title)) || hits[0];
      if (hit) return hit;
    } catch { /* try next id */ }
  }
  return null;
}

// Fallback for albums Deezer doesn't have: iTunes Search API (free, no auth).
// Returns a normalized hit ({ cover_xl, link, release_date }) or null.
async function itunesFallback(a, want, wantArtist) {
  try {
    const wantYear = Number(a.year);
    const r = await fetch("https://itunes.apple.com/search?media=music&entity=album&limit=25&term=" + encodeURIComponent(a.search_term));
    const data = (await r.json()).results || [];
    const hit = data.find((d) => {
      if (key(d.collectionName) !== want) return false;
      if (artistMatches(d.artistName, wantArtist)) return true;       // name confirms artist
      if (sameScript(key(d.artistName), wantArtist)) return false;     // same script, didn't match → wrong artist
      // Cross-script (e.g. Latin iTunes name vs Hebrew want): can't compare names,
      // so guard with year proximity to reject tributes/covers/re-recordings.
      const y = Number((d.releaseDate || "").slice(0, 4));
      return !Number.isFinite(y) || !Number.isFinite(wantYear) || Math.abs(y - wantYear) <= 6;
    });
    if (!hit) return null;
    const art = (hit.artworkUrl100 || "").replace(/\/\d+x\d+bb?\./, "/1200x1200bb.");
    if (!art) return null;
    return { cover_xl: art, link: hit.collectionViewUrl, release_date: hit.releaseDate || "", artist: { name: hit.artistName }, title: hit.collectionName, _itunes: true };
  } catch { return null; }
}

const results = [];
let n = 0;
for (const a of albums) {
  console.log(`[${++n}/${albums.length}] ${a.id}`);
  delete a._itunes; delete a.collectionUrl;
  const outPath = join(outDir, `${a.id}.jpg`);

  if (!FORCE && a.verified === true && await fileExists(outPath)) {
    results.push({ id: a.id, status: "SKIP", got: "already verified" });
    continue;
  }

  try {
    const r = await fetch("https://api.deezer.com/search/album?limit=" + SEARCH_LIMIT + "&q=" + encodeURIComponent(a.search_term));
    const data = (await r.json()).data || [];
    const want = key(a.album_he);
    const wantArtist = key(a.artist_he);

    // Resolve the artist to Deezer id(s) so a same-title album by the wrong
    // artist can never win on title alone.
    const artistIds = await deezerArtistIds(a.artist_he);
    const byRightArtist = (d) => artistIds.has(d.artist?.id) || artistMatches(d.artist?.name, wantArtist);

    const exact = data.filter((d) => key(d.title) === want && d.cover_xl);
    // 1. exact title AND confirmed artist (prefer non-edition pressings).
    let hit = exact.find((d) => byRightArtist(d) && !EDITION.test(d.title))
           || exact.find((d) => byRightArtist(d));
    // 2. else look for the title inside the resolved artist's own catalog.
    if (!hit) hit = await albumFromArtistCatalog(artistIds, want);
    // 3. else a high-confidence fuzzy match, but only if the artist checks out.
    if (!hit) {
      const ranked = data
        .filter((d) => d?.cover_xl)
        .map((d) => ({ d, ...scoreCandidate(d, want, wantArtist, Number(a.year)) }))
        .sort((x, y) => y.score - x.score);
      if (ranked[0] && ranked[0].score >= 105 && byRightArtist(ranked[0].d)) hit = ranked[0].d;
    }
    // 4. else fall back to iTunes Search API.
    if (!hit) hit = await itunesFallback(a, want, wantArtist);

    if (!hit?.cover_xl) {
      a.verified = false;
      results.push({ id: a.id, status: "MISS", saw: data.slice(0, 2).map((d) => d.title).join(" | ") });
      await sleep(120); continue;
    }
    const img = await fetch(hit.cover_xl);
    await writeFile(outPath, Buffer.from(await img.arrayBuffer()));
    a.verified = true;
    a.source = hit.link || `https://www.deezer.com/album/${hit.id}`;
    const deezerYear = Number((hit.release_date || "").slice(0, 4));
    if (Number.isFinite(deezerYear)) {
      a.deezer_year = deezerYear;
      if (SYNC_YEAR_FROM_DEEZER) a.year = deezerYear;
    }
    results.push({ id: a.id, status: "ok", got: `${hit.artist?.name} — ${hit.title}${hit._itunes ? "  [iTunes]" : ""}` });
  } catch (e) {
    a.verified = false;
    results.push({ id: a.id, status: `ERR: ${e.message}` });
  }
  await sleep(120);
}

await writeFile(join(root, "albums.json"), JSON.stringify(albums, null, 2) + "\n");

console.log("\n=== fetch summary ===");
for (const r of results) console.log(`${r.status.padEnd(6)} ${r.id}${r.got ? "  ←  " + r.got : r.saw ? "  (saw: " + r.saw + ")" : ""}`);
const ok = results.filter((r) => r.status === "ok").length;
const skipped = results.filter((r) => r.status === "SKIP").length;
console.log(`\n${ok} verified & downloaded, ${skipped} skipped, of ${albums.length} candidates.`);
