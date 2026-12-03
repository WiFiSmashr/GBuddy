// Display-name checks. A first line of defence only: milestone 5 adds
// reports and an admin tool to hide names that get through.

// Plain letters, digits, spaces and _ - . only, so names can't use lookalike
// characters from other alphabets to impersonate someone.
const ALLOWED = /^[A-Za-z0-9 _.\-]+$/;

// Names that pretend to speak for GBuddy.
const RESERVED = ["admin", "administrator", "moderator", "gbuddy", "goonbuddy", "official", "staff", "support", "system"];

// Slurs and hate terms, matched after undoing common letter swaps (0→o, 1→i,
// 3→e, ...) and dropping separators. SUBSTRING terms match anywhere; WORD
// terms only as a whole word, so ordinary words that contain them still pass.
const SUBSTRING = ["nigg", "faggot", "tranny", "retard", "kike", "chink", "wetback", "hitler", "nazi", "kkk"];
const WORD = ["fag", "fags", "spic", "coon", "gook", "dyke", "negro"];

const LEET = { 0: "o", 1: "i", 3: "e", 4: "a", 5: "s", 7: "t", 8: "b", 9: "g", "@": "a", $: "s", "!": "i", "|": "i" };

function unleet(s) {
  return s.toLowerCase().replace(/[0-9@$!|]/g, (c) => LEET[c] || c);
}

// Returns { name } (cleaned) or { error } explaining what's wrong.
export function checkDisplayName(raw) {
  const name = String(raw == null ? "" : raw).trim().replace(/\s+/g, " ");
  if (name.length < 3 || name.length > 20) return { error: "Names must be 3 to 20 characters." };
  if (!ALLOWED.test(name)) return { error: "Use only letters, numbers, spaces, _ - and ." };
  const flat = unleet(name).replace(/[^a-z]/g, "");
  const words = unleet(name).split(/[^a-z]+/).filter(Boolean);
  if (RESERVED.some((r) => flat.includes(r))) return { error: "That name is reserved." };
  if (SUBSTRING.some((w) => flat.includes(w)) || words.some((w) => WORD.includes(w))) {
    return { error: "That name isn't allowed." };
  }
  return { name };
}
