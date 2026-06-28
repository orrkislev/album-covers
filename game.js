"use strict";

// ---- Hebrew-aware normalization (shared mental model with fetch-covers.mjs) ----
const FINALS = { "ך": "כ", "ם": "מ", "ן": "נ", "ף": "פ", "ץ": "צ" };
const normChar = (c) =>
  (FINALS[c] || c).replace(/[֑-ׇ]/g, "").toLowerCase();

// Split an answer into render tokens: letters (cells) and gaps (spaces / hyphens).
function tokenize(answer) {
  const tokens = [];
  let li = 0;
  for (const ch of String(answer)) {
    if (ch === " " || ch === "-" || ch === "־") tokens.push({ gap: true });
    else tokens.push({ ch, li: li++ });
  }
  return { tokens, letters: tokens.filter((t) => !t.gap).map((t) => t.ch) };
}

const $ = (id) => document.getElementById(id);

// ---- persistent progress (localStorage) ----
// progress[id] = { artist:{chars:[],locked:[],solved}, album:{…}, year:{…} }
const STORE = "album-quiz";
let progress = {};
function loadProgress() {
  try { progress = JSON.parse(localStorage.getItem(STORE)) || {}; } catch { progress = {}; }
}
function saveProgress() {
  try { localStorage.setItem(STORE, JSON.stringify(progress)); } catch { /* private mode */ }
}

const FIELD_DEFS = [
  { key: "artist", label: "אמן", icon: "🎤" },
  { key: "album", label: "אלבום", icon: "💿" },
  { key: "year", label: "שנה", icon: "📅" },
];
const answerFor = (album, key) => (key === "year" ? String(album.year) : album[key]);

// ---- state ----
let allAlbums = [];
let activeAlbum = null;
let fields = [];
let active = null; // active field controller
const score = { solved: 0, hints: 0, total: 0 };

// ---- field controller (OTP-style cells, auto-verifies on full fill) ----
function makeField({ key, label, icon, answer, initial, onChange }) {
  const { tokens, letters } = tokenize(answer);
  const cells = letters.map((_, i) => ({
    char: initial?.chars?.[i] || "",
    locked: !!initial?.locked?.[i],
  }));

  const wrap = document.createElement("div");
  // left-align fields with no Hebrew (English titles, year) so cells flow LTR
  const ltr = !/[א-ת]/.test(answer);
  wrap.className = `field field-${key}` + (ltr ? " ltr" : "");
  wrap.innerHTML = `
    <div class="field-head">
      <span class="field-label">${label}</span>
      <button class="btn hint">רמז 💡</button>
    </div>
    <div class="cells" tabindex="0"></div>`;
  const cellsEl = wrap.querySelector(".cells");
  const hintBtn = wrap.querySelector(".btn.hint");

  // Group each word's letter cells in a .word (keeps whole words on one line); rows wrap
  // between words. cellEls stays in answer order so render/cursor/state are unaffected.
  const cellEls = [];
  let word = null;
  for (const t of tokens) {
    if (t.gap) { word = null; continue; }
    if (!word) { word = document.createElement("span"); word.className = "word"; cellsEl.appendChild(word); }
    const c = document.createElement("span"); c.className = "cell"; word.appendChild(c); cellEls.push(c);
  }

  const f = { key, answer, letters, cells, cellEls, wrap, solved: !!initial?.solved, enabled: true };

  const cursor = () => {
    const i = cells.findIndex((c) => !c.locked && c.char === "");
    return i === -1 ? cells.length : i;
  };

  f.render = () => {
    const cur = active === f ? cursor() : -1;
    cells.forEach((c, i) => {
      const el = cellEls[i];
      el.textContent = c.char;
      el.className = "cell" + (c.char ? " filled" : "") + (c.locked ? " locked" : "") + (i === cur ? " cursor" : "");
    });
    wrap.classList.toggle("solved", f.solved);
    wrap.classList.toggle("locked-field", !f.enabled && !f.solved);
  };

  f.setEnabled = (on) => {
    f.enabled = on;
    hintBtn.disabled = !on || f.solved;
    f.render();
  };

  f.getState = () => ({
    chars: cells.map((c) => c.char),
    locked: cells.map((c) => c.locked),
    solved: f.solved,
  });

  // verify when every cell holds a character; correct → lock green, wrong → shake.
  const maybeVerify = () => {
    if (f.solved || cells.some((c) => c.char === "")) return;
    const ok = cells.every((c, i) => normChar(c.char) === normChar(letters[i]));
    if (ok) {
      f.solved = true;
      hintBtn.disabled = true;
    } else {
      wrap.classList.remove("shake"); void wrap.offsetWidth; wrap.classList.add("shake");
    }
  };

  const changed = () => { f.render(); maybeVerify(); f.render(); onChange?.(); };

  f.type = (ch) => {
    if (f.solved || !f.enabled) return;
    const i = cursor();
    if (i >= cells.length) return;
    cells[i].char = ch;
    cellEls[i].classList.add("pop");
    setTimeout(() => cellEls[i]?.classList.remove("pop"), 130);
    changed();
  };

  f.backspace = () => {
    if (f.solved || !f.enabled) return;
    for (let i = cells.length - 1; i >= 0; i--) {
      if (!cells[i].locked && cells[i].char) { cells[i].char = ""; break; }
    }
    f.render(); onChange?.();
  };

  f.hint = () => {
    if (f.solved || !f.enabled) return;
    let idx = -1;
    for (let j = 0; j < cells.length; j++) {
      if (normChar(cells[j].char) !== normChar(letters[j])) { idx = j; break; }
    }
    if (idx === -1) return;
    cells[idx].char = letters[idx];
    cells[idx].locked = true;
    score.hints++; updateScore();
    changed();
  };

  if (f.solved) hintBtn.disabled = true;
  hintBtn.addEventListener("click", (e) => { e.stopPropagation(); if (f.enabled) { setActive(f); f.hint(); } });
  // Mobile browsers allow soft-keyboard focus more reliably on pointerdown than click.
  wrap.addEventListener("pointerdown", () => { if (f.enabled) setActive(f); });
  wrap.addEventListener("click", () => { if (f.enabled) setActive(f); });

  return f;
}

function setActive(f) {
  active = f;
  fields.forEach((x) => x.wrap.classList.toggle("active", x === f && !x.solved));
  fields.forEach((x) => x.render());
  // Point the hidden input at this field so the mobile keyboard pops up (when the
  // call happens inside a tap) with the right layout. No-op on desktop.
  if (f && !f.solved) {
    ghost.inputMode = f.key === "year" ? "numeric" : "text";
    ghost.value = "";
    ghost.focus({ preventScroll: true });
  }
}

// ---- keyboard (only while a detail view is open) ----
const TYPEABLE = /^[א-תa-zA-Z0-9]$/; // Hebrew + Latin letters + digits
const ghost = $("ghost");

// Feed a single typed character into the active field, honoring the year/name split.
function feedChar(ch) {
  if (!active || active.solved || !active.enabled || !TYPEABLE.test(ch)) return;
  const isYear = active.key === "year";
  if (isYear === /[0-9]/.test(ch)) active.type(ch); // year → digits, names → letters
}

// Physical keyboard (desktop). When the hidden input is focused, its own input
// events handle typing instead — so skip here to avoid entering each char twice.
document.addEventListener("keydown", (e) => {
  if (!activeAlbum) return;
  if (e.key === "Escape") { e.preventDefault(); closeDetail(); return; }
  if (document.activeElement === ghost) return; // handled by the ghost-input listeners
  if (!active || active.solved) return;
  if (e.key === "Backspace") { e.preventDefault(); active.backspace(); return; }
  if (e.key.length === 1) feedChar(e.key);
});

// Soft keyboard (mobile) + physical keys while the hidden input is focused.
// We keep the input empty and mirror everything into the active field's cells.
ghost.addEventListener("input", () => {
  for (const ch of ghost.value) feedChar(ch);
  ghost.value = "";
});
ghost.addEventListener("beforeinput", (e) => {
  // Backspace fires here even though the input is empty (no "input" event then).
  if (e.inputType && e.inputType.startsWith("deleteContent") && active && !active.solved) {
    active.backspace();
  }
});

// ---- gallery ----
function renderGallery() {
  const g = $("gallery");
  g.innerHTML = "";
  for (const album of allAlbums) {
    const tile = document.createElement("button");
    tile.className = "tile";
    tile.dataset.id = album.id;
    tile.innerHTML = `
      <img loading="lazy" src="${album.image}" alt="עטיפת אלבום" />
      <span class="tile-pips" aria-hidden="true">
        ${FIELD_DEFS.map((d) => `<span class="pip" data-key="${d.key}" title="${d.label}"></span>`).join("")}
      </span>
      <span class="tile-name"></span>`;
    tile.addEventListener("click", () => openDetail(album, tile));
    g.appendChild(tile);
    paintTile(album);
  }
}

function paintTile(album) {
  const tile = document.querySelector(`.tile[data-id="${album.id}"]`);
  if (!tile) return;
  const p = progress[album.id] || {};
  // one dot per field — green when that field is solved
  FIELD_DEFS.forEach((d) => {
    tile.querySelector(`.pip[data-key="${d.key}"]`)?.classList.toggle("done", !!p[d.key]?.solved);
  });
  const done = FIELD_DEFS.every((d) => p[d.key]?.solved);
  tile.classList.toggle("done", done);
  tile.querySelector(".tile-name").textContent =
    done ? `${album.artist} · ${album.album} · ${album.year}` : "";
}

// Run a DOM mutation as a View Transition (graceful no-op fallback if unsupported).
// `before` sets view-transition-names needed in the OLD snapshot (captured on call).
function viewTransition(before, apply, cleanup) {
  before?.();
  if (!document.startViewTransition) { apply(); cleanup?.(); return; }
  document.startViewTransition(apply).finished.finally(() => cleanup?.());
}

// ---- detail (view-transition zoom) ----
async function openDetail(album, tileEl) {
  activeAlbum = album;
  $("cover-img").src = album.image;
  // decode before the transition so the cover morphs to the real image, not a blank
  // (the same image is already cached by the tile, so this is near-instant).
  try { await $("cover-img").decode(); } catch { /* fall through */ }
  if (activeAlbum !== album) return; // a different album was opened while decoding
  $("cover").querySelector(".sleeve").style.transform = ""; // clear any stale hover tilt

  const panel = $("panel");
  panel.innerHTML = "";
  const prog = (progress[album.id] ||= {});

  // sequential gating: a field unlocks only once the previous one is solved
  // (artist → album → year). advance() re-locks/unlocks and moves focus forward.
  const applyGating = () => fields.forEach((f, i) => f.setEnabled(i === 0 || fields[i - 1].solved));
  const advance = () => {
    applyGating();
    $("done-banner").hidden = !fields.every((f) => f.solved);
    if (active && active.solved) {
      const next = fields.find((f) => f.enabled && !f.solved);
      if (next) setActive(next);
    }
  };

  fields = FIELD_DEFS.map((d) =>
    makeField({
      ...d,
      answer: answerFor(album, d.key),
      initial: prog[d.key],
      onChange: () => {
        prog[d.key] = fields.find((f) => f.key === d.key).getState();
        saveProgress();
        advance();
      },
    })
  );
  fields.forEach((f) => { panel.appendChild(f.wrap); f.render(); });
  applyGating();
  $("done-banner").hidden = !fields.every((f) => f.solved);

  // audio preview hint (streamed from Deezer on demand; only if we know the album id)
  $("audio-btn").hidden = !album.deezerId;

  const tileImg = tileEl?.querySelector("img");
  viewTransition(
    () => { if (tileImg) tileImg.style.viewTransitionName = "cover"; },
    () => {
      if (tileImg) tileImg.style.viewTransitionName = "";
      $("overlay").hidden = false;
      $("cover-img").style.viewTransitionName = "cover";
      $("detail").style.viewTransitionName = "quiz-card";
    },
    () => { $("cover-img").style.viewTransitionName = ""; $("detail").style.viewTransitionName = ""; }
  );
  setActive(fields.find((f) => f.enabled && !f.solved) || fields[0]);
}

function closeDetail() {
  if (!activeAlbum) return;
  // persist final state of every field
  const prog = (progress[activeAlbum.id] ||= {});
  fields.forEach((f) => { prog[f.key] = f.getState(); });
  saveProgress();
  paintTile(activeAlbum);
  updateScore();
  const album = activeAlbum;
  activeAlbum = null; active = null;
  ghost.blur(); // dismiss the mobile keyboard
  const audioEl = $("audio-el"); audioEl.pause(); audioEl.removeAttribute("src");
  const tile = document.querySelector(`.tile[data-id="${album.id}"]`);
  const tileImg = tile?.querySelector("img");
  viewTransition(
    () => { $("cover-img").style.viewTransitionName = "cover"; $("detail").style.viewTransitionName = "quiz-card"; },
    () => {
      $("cover-img").style.viewTransitionName = "";
      $("detail").style.viewTransitionName = "";
      $("overlay").hidden = true;
      if (tileImg) tileImg.style.viewTransitionName = "cover";
    },
    () => { if (tileImg) tileImg.style.viewTransitionName = ""; }
  );
  tile?.focus({ preventScroll: true });
}

// 3D tilt the sleeve toward the mouse while hovering the cover
(() => {
  const cover = $("cover");
  cover.addEventListener("pointermove", (e) => {
    const r = cover.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width - 0.5;
    const py = (e.clientY - r.top) / r.height - 0.5;
    cover.querySelector(".sleeve").style.transform = `rotateY(${px * 18}deg) rotateX(${-py * 18}deg)`;
  });
  cover.addEventListener("pointerleave", () => { cover.querySelector(".sleeve").style.transform = ""; });
})();

// ---- score / detailed stats ----
const albN = (n) => (n === 1 ? "אלבום אחד" : `${n} אלבומים`);
const bAlbN = (n) => (n === 1 ? "באלבום אחד" : `ב-${n} אלבומים`);

function updateScore() {
  let full = 0, artistAlbum = 0, artistOnly = 0;
  for (const a of allAlbums) {
    const p = progress[a.id] || {};
    const ar = !!p.artist?.solved, al = !!p.album?.solved, yr = !!p.year?.solved;
    if (ar && al && yr) full++;
    else if (ar && al) artistAlbum++;
    else if (ar) artistOnly++;
  }
  score.solved = full;

  const parts = [];
  if (full) parts.push(`הצלחת ${albN(full)}! 🎉`);
  if (artistAlbum) parts.push(`${bAlbN(artistAlbum)} גילית אמן ואלבום`);
  if (artistOnly) parts.push(`${bAlbN(artistOnly)} גילית את שם האמן בלבד`);
  if (!parts.length) parts.push(`עדיין לא גילית כלום — בהצלחה! 🎧  (${score.total} עטיפות)`);
  $("stats").textContent = parts.join(" · ");
}

function clearMemory() {
  if (!confirm("להתחיל מחדש ולמחוק את כל ההתקדמות? פעולה זו אינה הפיכה.")) return;
  progress = {};
  try { localStorage.removeItem(STORE); } catch { /* private mode */ }
  renderGallery();
  updateScore();
}

// ---- boot ----
$("back-btn").addEventListener("click", closeDetail);
$("clear-btn").addEventListener("click", clearMemory);
// click on the dark backdrop (not the card) closes the modal
$("overlay").addEventListener("click", (e) => { if (e.target === $("overlay")) closeDetail(); });
// resolve a fresh 30s preview URL from Deezer via JSONP (their urls are tokened/expire,
// and the API sends no CORS header, so a plain fetch is blocked). Cached per session.
const previewCache = {};
function deezerPreview(deezerId) {
  if (previewCache[deezerId] !== undefined) return Promise.resolve(previewCache[deezerId]);
  return new Promise((resolve) => {
    const cb = "dz_" + Math.random().toString(36).slice(2);
    const s = document.createElement("script");
    const done = (url) => { clearTimeout(timer); delete window[cb]; s.remove(); previewCache[deezerId] = url; resolve(url); };
    const timer = setTimeout(() => done(null), 8000);
    window[cb] = (d) => done((d.tracks?.data || []).map((t) => t.preview).find(Boolean) || null);
    s.onerror = () => done(null);
    s.src = `https://api.deezer.com/album/${deezerId}?output=jsonp&callback=${cb}`;
    document.head.appendChild(s);
  });
}

// audio hint: fetch a preview on first click, play from the start, auto-stop after ~7s
let audioTimer;
let spinTimer;
$("audio-btn").addEventListener("click", async (e) => {
  e.stopPropagation();
  const coverEl = $("cover");
  coverEl.classList.remove("audio-spin");
  void coverEl.offsetWidth; // restart one-shot spin on repeated clicks
  coverEl.classList.add("audio-spin");
  clearTimeout(spinTimer);
  spinTimer = setTimeout(() => coverEl.classList.remove("audio-spin"), 1800);

  const el = $("audio-el");
  if (!el.src) {
    if (!activeAlbum?.deezerId) return;
    const url = await deezerPreview(activeAlbum.deezerId);
    if (!url || !activeAlbum) return; // failed, or modal closed while resolving
    el.src = url;
  }
  el.currentTime = 0; el.play();
  clearTimeout(audioTimer);
  audioTimer = setTimeout(() => el.pause(), 7000);
});

fetch("data/metadata.json")
  .then((r) => r.json())
  .then((data) => {
    // shuffle the gallery order fresh on every load/refresh (Fisher-Yates)
    for (let i = data.length - 1; i > 0; i--) {
      const j = (Math.random() * (i + 1)) | 0;
      [data[i], data[j]] = [data[j], data[i]];
    }
    allAlbums = data;
    score.total = data.length;
    loadProgress();
    if (!data.length) { $("gallery").innerHTML = `<div class="empty">אין עדיין עטיפות. הרץ את הסקריפטים fetch ו־process.</div>`; return; }
    renderGallery();
    updateScore();
  })
  .catch(() => { $("gallery").innerHTML = `<div class="empty">שגיאה בטעינת הנתונים. ודא שהאתר מוגש דרך שרת (לא file://).</div>`; });
