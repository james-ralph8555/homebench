/** Finds things by the words someone types. */

export interface Searchable {
  name: string;
  /** Searched as well, but a match in the name is a better one */
  context?: string;
}

const CONTEXT_PENALTY = 10;

/** 0 where a word starts the text, 1 where it starts a word in it, 2 elsewhere, null if it does not occur. */
function rankWord(text: string, word: string): number | null {
  let best: number | null = null;
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    if (at === 0) return 0;
    if (!/[\p{L}\p{N}]/u.test(text[at - 1])) return 1;
    best = 2;
  }
  return best;
}

/** The entries in which all typed words occur, best match first. Equal matches keep their order. */
export function search<T extends Searchable>(entries: readonly T[], typed: string): T[] {
  const phrase = typed.trim().toLowerCase();
  if (!phrase) return [...entries];
  const words = phrase.split(/\s+/);
  const ranked = entries.flatMap((entry) => {
    const name = entry.name.toLowerCase();
    const context = entry.context?.toLowerCase() ?? '';
    let rank = name === phrase ? -1 : 0;
    for (const word of words) {
      const inName = rankWord(name, word);
      if (inName === null && !context.includes(word)) return [];
      rank += inName ?? CONTEXT_PENALTY;
    }
    return [{ entry, rank }];
  });
  return ranked.sort((a, b) => a.rank - b.rank).map(({ entry }) => entry);
}
