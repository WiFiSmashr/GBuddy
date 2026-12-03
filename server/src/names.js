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

// Web addresses and phone numbers, so the leaderboards can't be used to
// advertise sites or share contact details.
const TLDS =
  "com|net|org|xyz|io|co|me|tv|gg|ly|app|site|info|biz|us|uk|ca|de|ru|link|club|live|fun|top|online|store|shop|vip|cc|to|sh|ai|lol|xxx|porn|sex|cam|chat|fans|social";
const LINK_PATTERNS = [
  /[a-z0-9]\.[a-z]{2,}/i, // something.com, mr.bean (no space after the dot)
  new RegExp("[a-z0-9][\\s_-]*(\\.|\\bdot\\b)[\\s_-]*(" + TLDS + ")\\b", "i"), // site . com, site dot com
  /dot[\s_-]*(com|net|org)/i, // sitedotcom
  /\b(www|https?)\b/i,
];
const MAX_DIGITS = 6; // 7 or more digits looks like a phone number

function hasLinkOrPhone(name) {
  if ((name.match(/\d/g) || []).length > MAX_DIGITS) return true;
  return LINK_PATTERNS.some((p) => p.test(name));
}

// Returns { name } (cleaned) or { error } explaining what's wrong.
export function checkDisplayName(raw) {
  const name = String(raw == null ? "" : raw).trim().replace(/\s+/g, " ");
  if (name.length < 3 || name.length > 20) return { error: "Names must be 3 to 20 characters." };
  if (!ALLOWED.test(name)) return { error: "Use only letters, numbers, spaces, _ - and ." };
  if (hasLinkOrPhone(name)) return { error: "Names can't contain web addresses or phone numbers." };
  const flat = unleet(name).replace(/[^a-z]/g, "");
  const words = unleet(name).split(/[^a-z]+/).filter(Boolean);
  if (RESERVED.some((r) => flat.includes(r))) return { error: "That name is reserved." };
  if (SUBSTRING.some((w) => flat.includes(w)) || words.some((w) => WORD.includes(w))) {
    return { error: "That name isn't allowed." };
  }
  return { name };
}
