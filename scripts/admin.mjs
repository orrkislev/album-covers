// Local admin dashboard for the album pipeline. Serves admin.html + the image
// folders, and exposes a small JSON API that shells out to the existing
// fetch-covers.mjs / remove-text.mjs scripts (no pipeline logic duplicated here).
// Local tool only — binds to 127.0.0.1, no auth. Run: node scripts/admin.mjs [port]
import { createServer } from "node:http";
import { readFile, writeFile, unlink, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, normalize, extname } from "node:path";
import { spawn } from "node:child_process";
import { buildMetadata } from "./metadata.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.argv[2]) || 8014;

const fileExists = (p) => stat(p).then(() => true).catch(() => false);
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".json": "application/json; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml" };
const json = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify(obj)); };
const body = (req) => new Promise((resolve) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { try { resolve(JSON.parse(b || "{}")); } catch { resolve({}); } }); });

// Run a pipeline script as a child process, capturing combined output.
const run = (args) => new Promise((resolve) => {
  const p = spawn(process.execPath, args, { cwd: root });
  let out = "";
  p.stdout.on("data", (d) => (out += d));
  p.stderr.on("data", (d) => (out += d));
  p.on("close", (code) => resolve({ code, out }));
});

const readJson = (p, fallback) => readFile(p, "utf8").then(JSON.parse).catch(() => fallback);
const albumsPath = join(root, "albums.json");
const qcPath = join(root, "data", "qc.json");

async function state() {
  const albums = await readJson(albumsPath, []);
  const qc = await readJson(qcPath, {});
  const rows = await Promise.all(albums.map(async (a) => ({
    id: a.id, artist_he: a.artist_he, album_he: a.album_he, year: a.year,
    search_term: a.search_term, verified: !!a.verified, source: a.source || null,
    hasOriginal: await fileExists(join(root, "images", "original", `${a.id}.jpg`)),
    hasProcessed: await fileExists(join(root, "images", "processed", `${a.id}.png`)),
    qc: qc[a.id] || "pending",
  })));
  return { albums: rows };
}

createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const path = decodeURIComponent(url.pathname);

  if (path.startsWith("/api/")) {
    try {
      if (path === "/api/state") return json(res, 200, await state());

      if (path === "/api/add" && req.method === "POST") {
        const a = await body(req);
        if (!a.id || !a.artist_he || !a.album_he) return json(res, 400, { error: "id, artist_he, album_he required" });
        const albums = await readJson(albumsPath, []);
        if (albums.some((x) => x.id === a.id)) return json(res, 400, { error: "id already exists" });
        albums.push({ id: a.id, artist_he: a.artist_he, album_he: a.album_he, year: Number(a.year) || null, search_term: a.search_term || `${a.artist_he} ${a.album_he}` });
        await writeFile(albumsPath, JSON.stringify(albums, null, 2) + "\n");
        return json(res, 200, { ok: true });
      }

      if (path === "/api/fetch" && req.method === "POST") {
        const r = await run(["scripts/fetch-covers.mjs"]);
        return json(res, 200, r);
      }

      if (path === "/api/process" && req.method === "POST") {
        const { id } = await body(req);
        if (!id) return json(res, 400, { error: "id required" });
        const r = await run(["scripts/remove-text.mjs", id]);
        return json(res, 200, r);
      }

      if (path === "/api/qc" && req.method === "POST") {
        const { id, verdict } = await body(req);          // approved | rejected | pending
        const qc = await readJson(qcPath, {});
        if (verdict === "pending") delete qc[id]; else qc[id] = verdict;
        if (verdict === "rejected") await unlink(join(root, "images", "processed", `${id}.png`)).catch(() => {});
        await writeFile(qcPath, JSON.stringify(qc, null, 2) + "\n");
        const count = await buildMetadata(root);
        return json(res, 200, { ok: true, inGame: count });
      }

      if (path === "/api/delete" && req.method === "POST") {
        const { id } = await body(req);
        const albums = await readJson(albumsPath, []);
        await writeFile(albumsPath, JSON.stringify(albums.filter((a) => a.id !== id), null, 2) + "\n");
        const qc = await readJson(qcPath, {});
        delete qc[id];
        await writeFile(qcPath, JSON.stringify(qc, null, 2) + "\n");
        await unlink(join(root, "images", "original", `${id}.jpg`)).catch(() => {});
        await unlink(join(root, "images", "processed", `${id}.png`)).catch(() => {});
        const count = await buildMetadata(root);
        return json(res, 200, { ok: true, inGame: count });
      }

      if (path === "/api/rebuild" && req.method === "POST") {
        return json(res, 200, { ok: true, inGame: await buildMetadata(root) });
      }

      return json(res, 404, { error: "no such endpoint" });
    } catch (e) {
      return json(res, 500, { error: e.message });
    }
  }

  // --- static files (dashboard + images) ---
  let p = path === "/" ? "/admin.html" : path;
  const file = join(root, normalize(p).replace(/^(\.\.[/\\])+/, ""));
  try {
    const buf = await readFile(file);
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] || "application/octet-stream" });
    res.end(buf);
  } catch {
    res.writeHead(404); res.end("not found");
  }
}).listen(port, "127.0.0.1", () => console.log(`admin dashboard on http://localhost:${port}`));
