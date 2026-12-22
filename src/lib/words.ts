// Matching subjects and label names by their words, loosely: "Sainsburys",
// "Sainsbury's" and "Sainsbury" are one word, as are "scaffold" and "scaffolding".

// The small talk of email, which says nothing about where mail belongs.
const COMMON_WORDS = new Set(
  "about after again also been before could dear email enquiry from have hello here information just more need needed next only over please query question regarding reminder reply request some than thank thanks that their them then there these they this today tomorrow update updated week what when where which will with would your yours invoice order meeting monday tuesday wednesday thursday friday saturday sunday january february march april june july august september october november december".split(" "),
);

// A word without its ending.
export function stem(word: string): string {
  const w = word.toLowerCase().replace(/['’]/g, "");
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 6 && w.endsWith("ing")) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

// The same word, or one the start of the other ("account", "accountant").
export function alike(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short.length >= 5 && long.length - short.length <= 4 && long.startsWith(short);
}

// The words of a text worth matching on, stemmed: short ones only when written
// as initials ("JR", "VAT").
export const keywords = (text: string): string[] => [
  ...new Set(
    text
      .replace(/['’]/g, "")
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => /\p{L}/u.test(w) && (w.length >= 4 || /^[A-Z]{2,3}$/.test(w)))
      .filter((w) => !COMMON_WORDS.has(w.toLowerCase()) && !/^(re|fw|fwd)$/i.test(w))
      .map(stem),
  ),
];
