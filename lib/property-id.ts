// Property IDs: two letters from the owner's name, then ONE running number across all properties, starting at 001 with
// the oldest property. Each number is used once, whatever the letters: CP001, JC002, DL003, ... (a second property of
// Chris Paxton would be CP017 if it is the 17th property added).

// words that are not part of a person's or company's name for this purpose
const SKIP = new Set(["de", "da", "do", "das", "dos", "e", "and", "&", "lda", "ltd", "limited", "sa", "unipessoal", "the", "dr", "mr", "mrs", "ms"]);

/** The two-letter prefix for an owner: first letter of the first name and of the last name (A-Z only). */
export function initialsOf(name: string | null | undefined): string {
  const words = String(name ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !SKIP.has(w.toLowerCase()));
  if (words.length === 0) return "XX";
  if (words.length === 1) return (words[0] + "X").slice(0, 2).toUpperCase();
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

/** The next ID: the prefix and the next number in the one running sequence (the highest number in use, plus one). */
export function nextPropertyNo(prefix: string, used: string[]): string {
  let max = 0;
  for (const u of used) {
    const m = /^[A-Z]{2}(\d+)$/.exec(u);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}${String(max + 1).padStart(3, "0")}`;
}
