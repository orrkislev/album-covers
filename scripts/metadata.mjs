// Single source of truth for building data/metadata.json (the game's album list).
// A verified album is "in the game" once it has a processed (text-free) cover on disk
// and hasn't been QC-rejected. Used by both remove-text.mjs and admin.mjs.
import { readFile, writeFile, readdir } from "node:fs/promises";
import { join } from "node:path";

export async function buildMetadata(root) {
  const albums = JSON.parse(await readFile(join(root, "albums.json"), "utf8"));
  const outDir = join(root, "images", "processed");
  const processed = new Set(
    (await readdir(outDir).catch(() => []))
      .filter((f) => f.endsWith(".png"))
      .map((f) => f.slice(0, -4))
  );
  const qc = JSON.parse(await readFile(join(root, "data", "qc.json"), "utf8").catch(() => "{}"));

  const metadata = albums
    .filter((a) => a.verified && processed.has(a.id) && qc[a.id] !== "rejected")
    .map((a) => ({
      id: a.id,
      artist: a.artist_he,
      album: a.album_he,
      year: a.year,
      image: `images/processed/${a.id}.png`,
      deezerId: (a.source || "").match(/album\/(\d+)/)?.[1] || null,
    }));

  await writeFile(join(root, "data", "metadata.json"), JSON.stringify(metadata, null, 2) + "\n");
  return metadata.length;
}
