interface RawMulberryEntry {
  id: string;
  src: string;
}

interface IndexedSymbol {
  id: string;
  src: string;
  stem: string;
  tokens: string[];
}

let cachedIndex: IndexedSymbol[] | null = null;
let loadingPromise: Promise<IndexedSymbol[]> | null = null;

function tokenize(text: string): string[] {
  return text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

function buildIndex(entries: RawMulberryEntry[]): IndexedSymbol[] {
  return entries.map((entry) => {
    const file = entry.src.split('/').pop() ?? '';
    const stem = file.replace(/\.svg$/i, '').replace(/[_-]+/g, ' ').trim();
    const idTail = entry.id.split('.').pop() ?? '';
    const tokens = Array.from(
      new Set([...tokenize(stem), ...tokenize(idTail)])
    );
    return {
      id: entry.id,
      src: entry.src,
      stem: stem.toLowerCase(),
      tokens
    };
  });
}

export async function loadMulberrySymbolIndex(): Promise<IndexedSymbol[]> {
  if (cachedIndex) return cachedIndex;
  if (!loadingPromise) {
    loadingPromise = import('../api/mulberry-symbols.json')
      .then((mod) => {
        const list = (mod.default ?? mod) as RawMulberryEntry[];
        cachedIndex = buildIndex(Array.isArray(list) ? list : []);
        return cachedIndex;
      })
      .catch(() => {
        cachedIndex = [];
        return cachedIndex;
      });
  }
  return loadingPromise;
}

const STOP_WORDS = new Set([
  'a',
  'an',
  'the',
  'to',
  'of',
  'in',
  'on',
  'at',
  'for',
  'my',
  'please',
  'want',
  'need',
  'is',
  'am',
  'are'
]);

/**
 * Matches an English keyword hint or tile label against Cboard's bundled
 * offline Mulberry SVG symbol catalog (3,436 pictograms).
 */
export async function matchMulberrySymbol(
  hint: string,
  fallbackLabel = ''
): Promise<{ src: string; id: string } | null> {
  const index = await loadMulberrySymbolIndex();
  if (!index.length) return null;

  const candidates = [hint, fallbackLabel]
    .map((v) => v.trim())
    .filter((v) => v.length > 0);

  for (const query of candidates) {
    const normalized = query
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
    if (!normalized) continue;

    // 1. Exact stem match
    const exact = index.find((item) => item.stem === normalized);
    if (exact) return { src: exact.src, id: exact.id };

    // 2. Token overlap scoring
    const rawTokens = tokenize(normalized);
    const queryTokens = rawTokens.filter((t) => !STOP_WORDS.has(t));
    const effectiveTokens = queryTokens.length > 0 ? queryTokens : rawTokens;
    if (!effectiveTokens.length) continue;

    let best: IndexedSymbol | null = null;
    let bestScore = 0;

    for (const item of index) {
      let score = 0;
      for (const qt of effectiveTokens) {
        if (item.tokens.includes(qt)) {
          score += 3;
        } else if (
          qt.length >= 4 &&
          item.tokens.some(
            (it) =>
              it.startsWith(qt) ||
              qt.startsWith(it) && it.length >= 4
          )
        ) {
          score += 1.5;
        }
      }
      if (score > 0) {
        // Prefer concise exact-scope pictograms over overly specific variants.
        const lengthPenalty = Math.max(0, item.tokens.length - effectiveTokens.length) * 0.2;
        const adjusted = score - lengthPenalty;
        if (adjusted > bestScore) {
          bestScore = adjusted;
          best = item;
        }
      }
    }

    if (best && bestScore >= 1.5) {
      return { src: best.src, id: best.id };
    }
  }

  return null;
}

export const FITZGERALD_TILE_COLORS: Record<string, string> = {
  pronoun: '#fff176', // yellow — people / pronouns
  person: '#fff176',
  verb: '#a5d6a7', // green — actions / verbs
  action: '#a5d6a7',
  noun: '#ffcc80', // orange — things / nouns / food
  object: '#ffcc80',
  adjective: '#90caf9', // blue — feelings / descriptors
  descriptor: '#90caf9',
  social: '#f48fb1', // pink — polite / social / greetings
  question: '#ce93d8', // purple — questions / places
  place: '#ce93d8',
  default: '#fff176'
};

export function colorForPartOfSpeech(category?: string): string {
  const key = (category ?? '').toLowerCase().trim();
  return FITZGERALD_TILE_COLORS[key] ?? FITZGERALD_TILE_COLORS.default;
}
