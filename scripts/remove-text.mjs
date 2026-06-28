// Strip artist/album text from covers using Gemini's image model ("Nano Banana").
// Reads verified albums, sends each original cover + an inpaint prompt, writes the
// text-free result to images/processed/<id>.png, then builds data/metadata.json.
// Idempotent: skips ids already processed. Run: GEMINI_API_KEY=... node scripts/remove-text.mjs
import { GoogleGenAI } from "@google/genai";
import { readFile, writeFile, mkdir, access } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { buildMetadata } from "./metadata.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const origDir = join(root, "images", "original");
const outDir = join(root, "images", "processed");
const dataDir = join(root, "data");
await mkdir(outDir, { recursive: true });
await mkdir(dataDir, { recursive: true });

// Load GEMINI_API_KEY from .env (no extra dep).
const env = await readFile(join(root, ".env"), "utf8").catch(() => "");
for (const line of env.split("\n")) {
  const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
}
const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) throw new Error("GEMINI_API_KEY not set (.env or env var).");

const ai = new GoogleGenAI({ apiKey });
// Nano Banana 2; falls back to the 2.5 flash image model if the preview id is rejected.
const MODELS = ["gemini-3-pro-image-preview", "gemini-2.5-flash-image"];
const PROMPT =
  "Remove ALL text and lettering from this album cover. This includes: the artist name, " +
  "the album title, any printed words, AND ALSO stylized/handwritten signatures, painted " +
  "or scribbled wordmarks, and any band/artist logo even when it is printed on an object " +
  "or piece of clothing (e.g. a logo on a hoodie or shirt) — replace such a logo with the " +
  "plain fabric/material that surrounds it. Inpaint every cleared area naturally so it " +
  "blends seamlessly with the surrounding artwork: match colors, textures, fabric weave, " +
  "lighting and patterns. Keep every non-text element (faces, objects, illustration, " +
  "photography, background) exactly as-is. Keep the same square composition and " +
  "dimensions. Output only the edited image.";

const exists = (p) => access(p).then(() => true).catch(() => false);

async function strip(buf, mime) {
  const image = { inlineData: { data: buf.toString("base64"), mimeType: mime } };
  let lastErr;
  for (const model of MODELS) {
    try {
      const res = await ai.models.generateContent({
        model,
        contents: [{ role: "user", parts: [{ text: PROMPT }, image] }],
      });
      const parts = res.candidates?.[0]?.content?.parts || [];
      const out = parts.find((p) => p.inlineData?.data);
      if (out) return Buffer.from(out.inlineData.data, "base64");
      lastErr = new Error("no image in response");
    } catch (e) {
      lastErr = e;
      if (!/not found|not supported|invalid|permission/i.test(e.message)) throw e; // real error → stop
    }
  }
  throw lastErr;
}

const albums = JSON.parse(await readFile(join(root, "albums.json"), "utf8"));
const verified = albums.filter((a) => a.verified);
const onlyIds = process.argv.slice(2); // optional: specific ids to (re)process
const force = onlyIds.length > 0;       // explicit ids → overwrite existing output
const queue = force ? verified.filter((a) => onlyIds.includes(a.id)) : verified;

const done = [];
for (const a of queue) {
  const src = join(origDir, `${a.id}.jpg`);
  const dst = join(outDir, `${a.id}.png`);
  if (!(await exists(src))) { console.log(`skip ${a.id} (no original)`); continue; }
  if (!force && await exists(dst)) { console.log(`skip ${a.id} (already processed)`); done.push(a); continue; }
  try {
    const buf = await strip(await readFile(src), "image/jpeg");
    await writeFile(dst, buf);
    done.push(a);
    console.log(`ok   ${a.id}`);
  } catch (e) {
    console.log(`FAIL ${a.id}: ${e.message}`);
  }
}

// Rebuild metadata.json (shared with the admin dashboard).
const count = await buildMetadata(root);
console.log(`\nprocessed this run: ${done.length}. metadata.json now has ${count} albums.`);
