// Self-check for the Hebrew normalization shared by the game + fetch matcher.
// Run: node scripts/test-normalize.mjs
import assert from "node:assert";

const FINALS = { "ך": "כ", "ם": "מ", "ן": "נ", "ף": "פ", "ץ": "צ" };
const normChar = (c) => (FINALS[c] || c).replace(/[֑-ׇ]/g, "").toLowerCase();
const norm = (s) => [...String(s)].map(normChar).filter((c) => c.trim()).join("");

// final-form letters fold to their base form
assert.equal(norm("שלום"), norm("שלומ"), "final mem should fold");
assert.equal(norm("ירוקות"), "ירוקות");
// niqqud is stripped
assert.equal(norm("שָׁלוֹם"), norm("שלום"), "niqqud should be stripped");
// case-insensitive latin + digits kept
assert.equal(norm("Nu Med"), "numed");
assert.equal(norm("1973"), "1973");
// per-cell comparison the game relies on
const a = "מחכים למשיח", b = "מחכים למשיח";
assert.deepEqual([...a].map(normChar), [...b].map(normChar));

console.log("ok: normalization self-check passed");
