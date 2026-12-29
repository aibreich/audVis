/**
 * Finds words that rhyme, by sound rather than spelling ("though" / "go", not
 * "though" / "tough"). The pronunciations are in rhyme-data.js, which is only
 * loaded once lyrics are used.
 */
class RhymeFinder {
  /** Words too common to count as a rhyme unless they end a line. */
  static FILLER = new Set(
    (
      "a an the and or but if so to of in on at by for from with as is am are was were be been " +
      "do does did has have had i me my we us our you your he him his she her it its they them " +
      "their this that these those there then than not no can could would should will just get got " +
      "oh ooh uh ah yeah hey la na da i'm i'll i'd i've you're you'll we're they're it's that's don't"
    ).split(" "),
  );

  constructor() {
    this._words = new Map();
    this._cache = new Map();
    this._nextGroup = 0;
  }

  load() {
    this._loading ??= new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = "lyrics/rhyme-data.js";
      script.onload = () => {
        this._read(RHYME_DATA);
        resolve();
      };
      // Without the dictionary, rhymes fall back to spelling
      script.onerror = resolve;
      document.head.append(script);
    });
    return this._loading;
  }

  _read(data) {
    for (const row of data.split("\n")) {
      const [sound, words] = row.split(":");
      const parts = sound.split(" ");
      const syllables = Number(parts.pop());
      // "cot" and "caught" sound alike in rap and in most accents
      const key = parts
        .map((p, i) => (p === "AO" && parts[i + 1] !== "R" ? "AA" : p))
        .join(" ");
      for (const word of words.split(" ")) {
        this._words.set(word, { key, syllables });
      }
    }
    this._cache.clear();
  }

  /** @returns {{key: string, syllables: number}|null} */
  sound(text) {
    const word = text
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .replace(/^[^a-z']+|[^a-z']+$/g, "");
    if (!/[a-z]/.test(word)) return null;
    if (!this._cache.has(word)) this._cache.set(word, this._lookUp(word));
    return this._cache.get(word);
  }

  _lookUp(word) {
    const known = (w) => this._words.get(w);
    const exact =
      known(word) ??
      known(word.replace(/'/g, "")) ??
      (/in'?$/.test(word) ? known(word.replace(/'?$/, "").concat("g")) : null);
    if (exact) return exact;

    const letters = word.replace(/[^a-z]/g, "");
    const syllables = Math.max(
      1,
      (letters.replace(/e$/, "").match(/[aeiouy]+/g) ?? []).length,
    );
    // Slang and names: borrow the sound of the longest known ending
    for (let i = 1; letters.length - i >= 3; i++) {
      const ending = known(letters.slice(i));
      if (ending) return { key: ending.key, syllables };
    }
    const tail = letters.match(/[aeiouy]+[^aeiouy]*e?$/)?.[0] ?? letters;
    return { key: `spelled ${tail}`, syllables };
  }

  /** The same key with similar consonants merged: "metal" / "medals". */
  static loosen(key) {
    if (key.startsWith("spelled")) return key;
    return key
      .replace(/\b(P|T|K|B|D|G)\b/g, "t")
      .replace(/\b(M|N|NG)\b/g, "n")
      .replace(/\b(S|Z|SH|ZH|CH|JH)\b/g, "s")
      .replace(/\b(F|V|TH|DH)\b/g, "f")
      .replace(/ s$/, "");
  }

  /**
   * Sets `word.rhyme` to a group number, or -1, for every word. Words that
   * already belong to a group keep it, so colors never change once shown.
   */
  annotate(lines) {
    const found = [];
    lines.forEach((line, row) => {
      line.words.forEach((word, i) => {
        word.rhyme ??= -1;
        const sound = this.sound(word.text);
        if (!sound) return;
        const text = word.text.toLowerCase().replace(/[^a-z]/g, "");
        const last = i === line.words.length - 1;
        if (!last && RhymeFinder.FILLER.has(word.text.toLowerCase())) return;
        found.push({ word, row, last, text, key: sound.key });
      });
    });

    const parent = found.map((_, i) => i);
    const root = (i) => {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]];
      return i;
    };
    for (let a = 0; a < found.length; a++) {
      for (let b = a + 1; b < found.length; b++) {
        if (found[b].row - found[a].row > 4) break;
        if (this._rhymes(found[a], found[b])) parent[root(b)] = root(a);
      }
    }

    const groups = new Map();
    found.forEach((entry, i) => {
      const id = root(i);
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(entry);
    });
    for (const members of groups.values()) {
      if (new Set(members.map((m) => m.text)).size < 2) continue;
      const existing = members.find((m) => m.word.rhyme >= 0);
      const group = existing ? existing.word.rhyme : this._nextGroup++;
      for (const m of members) if (m.word.rhyme < 0) m.word.rhyme = group;
    }
  }

  _rhymes(a, b) {
    if (a.text === b.text) return false;
    const distance = b.row - a.row;
    const bothEnd = a.last && b.last;
    const vowels = a.key.match(/\b[AEIOU][A-Z]\b/g)?.length ?? 1;
    if (a.key === b.key) {
      if (bothEnd) return true;
      // An open vowel alone ("go", "know") is too common inside lines
      const weak = !a.key.includes(" ");
      return distance <= (weak ? 0 : 2) || (distance === 1 && (a.last || b.last));
    }
    if (RhymeFinder.loosen(a.key) !== RhymeFinder.loosen(b.key)) return false;
    return bothEnd ? distance <= 2 : vowels >= 2 && distance <= 1;
  }
}
