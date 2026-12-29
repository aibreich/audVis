/**
 * Joins the best of several lyrics libraries. Some have the right words but only
 * know when lines start, some have word times but misheard words, and some blank
 * out swearing.
 */

const bareWord = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}*]/gu, "");

/** 1 for the same word, down to 0 for words with nothing in common. */
function wordLikeness(a, b) {
  if (a === b) return 1;
  // Censored words: "f**k" is "fuck"
  if (/[*]/.test(a + b)) {
    const [starred, other] = a.includes("*") ? [a, b] : [b, a];
    const pattern = starred.replace(/[^\p{L}\p{N}*]/gu, "").replace(/\*+/g, ".+");
    return new RegExp(`^${pattern}$`, "u").test(other) ? 0.9 : 0;
  }
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(
        row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    row = next;
  }
  return 1 - row[b.length] / Math.max(a.length, b.length);
}

/**
 * Pairs up the words of two versions of a song, in order.
 * @param {Array} lines the lines whose words are wanted
 * @param {Array} timed the lines whose word times are wanted
 * @returns {{pairs: Map, share: number}} word -> timed word, and how much of
 *   the shorter version was found in the other
 */
function matchWords(lines, timed) {
  const ours = lines.flatMap((line, i) => {
    // Within a line, only a rough time is known for each word
    const until = Math.max(line.start + 0.5, Math.min(line.end, lines[i + 1]?.start ?? line.end));
    return line.words.map((word, k) => ({
      word,
      text: bareWord(word.text),
      time: line.start + ((until - line.start) * k) / line.words.length,
      from: line.start,
      // The end of a line is a guess, but the next one is a sure limit
      to: Math.max(until, Math.min(line.start + 15, lines[i + 1]?.start ?? line.end)),
    }));
  });
  const theirs = timed.flatMap((line) =>
    line.words.map((word) => ({ word, text: bareWord(word.text), time: word.start })),
  );
  const n = ours.length;
  const m = theirs.length;
  const best = Array.from({ length: n + 1 }, () => new Float32Array(m + 1));
  const score = (a, b) => {
    // A long line can start with a rest or end with one
    if (b.time < a.from - 2 || b.time > a.to + 2) return 0;
    const apart = Math.min(3, Math.abs(a.time - b.time));
    const like = wordLikeness(a.text, b.text);
    return like >= 0.6 ? like - apart * 0.05 : 0;
  };
  const scores = ours.map((a) => theirs.map((b) => score(a, b)));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      best[i][j] = Math.max(
        best[i + 1][j],
        best[i][j + 1],
        scores[i][j] ? scores[i][j] + best[i + 1][j + 1] : 0,
      );
    }
  }
  const pairs = new Map();
  let nextOurs = 0;
  let nextTheirs = 0;
  const pair = (i, j) => {
    // As many words left over on both sides: heard differently, same places
    const extra = i - nextOurs;
    if (extra > 0 && extra <= 3 && extra === j - nextTheirs) {
      for (let k = 0; k < extra; k++) {
        const [a, b] = [ours[nextOurs + k], theirs[nextTheirs + k]];
        if (Math.abs(a.time - b.time) < 2) pairs.set(a.word, b.word);
      }
    }
    pairs.set(ours[i].word, theirs[j].word);
    nextOurs = i + 1;
    nextTheirs = j + 1;
    alike++;
  };
  let alike = 0;
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (scores[i][j] && best[i][j] === Math.fround(scores[i][j] + best[i + 1][j + 1])) {
      pair(i++, j++);
    } else if (best[i][j] === best[i + 1][j]) i++;
    else j++;
  }
  return { pairs, share: alike / Math.max(1, Math.min(n, m)) };
}

/**
 * How many seconds later than ours the other library has the same song, or null
 * if there is no steady difference. A file made for another release can be
 * seconds off from start to end.
 */
function steadyShift(lines, other) {
  const opening = (line) => line.words.map((w) => bareWord(w.text)).join("").slice(0, 14);
  const places = new Map();
  for (const line of other) {
    const key = opening(line);
    places.set(key, [...(places.get(key) ?? []), line.start]);
  }
  // A chorus fits in several places, so every line lists all of them, and the
  // difference that suits the most lines wins
  const apart = lines.flatMap((line, i) =>
    (places.get(opening(line)) ?? [])
      .map((start) => ({ i, by: start - line.start }))
      .filter(({ by }) => Math.abs(by) < 15),
  ).sort((a, b) => a.by - b.by);
  const shared = new Set(apart.map(({ i }) => i)).size;
  let best = { count: 0 };
  for (let from = 0; from < apart.length; from++) {
    const near = apart.slice(from).filter(({ by }) => by <= apart[from].by + 0.8);
    const count = new Set(near.map(({ i }) => i)).size;
    if (count > best.count) best = { count, by: near[near.length >> 1].by };
  }
  return best.count >= 6 && best.count >= shared * 0.6 ? best.by : null;
}

/**
 * How far to move our lines so that they agree with most of the libraries.
 * It takes two others that agree to overrule ours.
 * @param {Array<number|null>} shifts steadyShift of each other library
 */
function voteShift(shifts) {
  const votes = shifts.filter((by) => by !== null).sort((a, b) => a - b);
  const backing = (at) => votes.filter((by) => Math.abs(by - at) <= 0.8);
  const best = votes
    .map(backing)
    .reduce((a, b) => (b.length > a.length ? b : a), []);
  const by = best[best.length >> 1] ?? 0;
  const enough = best.length >= 2 && best.length > backing(0).length + 1;
  return Math.abs(by) > 1 && (enough || (best.length === 2 && !backing(0).length)) ? by : 0;
}

function moveLines(lines, by) {
  if (!by) return lines;
  return lines.map((line) => ({
    ...line,
    start: line.start + by,
    end: line.end + by,
    words: line.words.map((word) => ({
      ...word,
      start: word.start + by,
      end: word.end + by,
    })),
  }));
}

/**
 * Gives lines timed as a whole the word times found by matchWords. The lines
 * themselves stay where the more careful library has them.
 */
function borrowTimes(lines, pairs) {
  const late = lines.map((line) => {
    const first = pairs.get(line.words[0]);
    return first ? first.start - line.start : null;
  });
  const sorted = late.filter((by) => by !== null).sort((a, b) => a - b);
  const at = (share) => sorted[Math.round((sorted.length - 1) * share)] ?? 0;
  const usual = at(0.5);
  // Measured on real songs: 0.4 to 0.57 where the other library was careful,
  // 0.74 where its lines started clearly off
  const careful = at(0.9) - at(0.1) <= 0.65;
  const joined = lines.map((line, index) => {
    const { words } = line;
    const found = words.filter((w) => pairs.has(w)).length;
    // Too little to go by: this line stays timed as a whole
    if (!line.byLine || found < Math.max(1, words.length / 2)) return line;

    const next = lines[index + 1]?.start ?? Infinity;
    // A line that starts off by its own amount still has the right rhythm, so
    // it is moved to where we know it starts
    const off = late[index] !== null && Math.abs(late[index] - usual) <= 1.5
      ? late[index]
      : usual;
    const by = careful && Math.abs(off - usual) <= 0.6 ? usual : off;
    const result = words.map((word) => {
      const times = pairs.get(word);
      if (!times) return { text: word.text };
      return { text: word.text, start: times.start - by, end: times.end - by };
    });
    // Words the other library lacks share the time between their neighbours
    for (let i = 0; i < result.length; i++) {
      if (result[i].start !== undefined) continue;
      let last = i;
      while (last + 1 < result.length && result[last + 1].start === undefined) last++;
      const group = words.slice(i, last + 1);
      const weights = group.map((w) => countSyllables(w.text));
      const usual = weights.reduce((sum, w) => sum + w, 0) * 0.2;
      const after = result[last + 1]?.start;
      let from = i ? result[i - 1].end : Math.min(line.start, after - 0.05);
      let to = after ?? Math.max(from + 0.1, Math.min(from + usual, next));
      if (!i) from = Math.max(from, to - usual * 2);
      if (to - from < 0.03 * group.length) {
        // No gap to share: take some of the word before
        from = i ? Math.max(result[i - 1].start + 0.05, to - usual) : to - usual;
        to = Math.max(to, from + 0.03 * group.length);
      }
      const total = weights.reduce((sum, w) => sum + w, 0);
      let at = from;
      group.forEach((_, k) => {
        result[i + k].start = at;
        at += ((to - from) * weights[k]) / total;
        result[i + k].end = at;
        result[i + k].guessed = true;
      });
      i = last;
    }
    result.forEach((word, i) => {
      if (i) word.start = Math.max(word.start, result[i - 1].start);
      word.end = Math.max(word.end, word.start);
    });
    // A careless library with a long hole inside a line has it wrong there
    const holes = result.some((w, i) => i && w.start - result[i - 1].start > 1.2);
    if (!careful && holes) return line;
    // The libraries disagree too much about this line
    if (Math.abs(result[0].start - line.start) > 0.6) return line;
    return { start: result[0].start, end: result.at(-1).end, words: result };
  });
  return joined.sort((a, b) => a.start - b.start);
}

/**
 * Puts back blanked-out words ("****") that another library spells out.
 * @returns {boolean} whether it could help
 */
function fillBlanks(lines, others) {
  if (!hasBlanks(lines) || !others.length) return false;
  const { pairs, share } = matchWords(lines, others);
  if (share < 0.6) return false; // not the same words
  let helped = false;
  const place = new Map(others.flatMap((line) => line.words).map((w, i) => [w, i]));
  const words = lines.flatMap((line) => line.words);
  words.forEach((word, i) => {
    const other = pairs.get(word);
    if (!word.text.includes("*") || !other || other.text.includes("*")) return;
    // Nothing left of the word to compare: trust only the exact spot between
    // the same two neighbours
    if (/^\*+$/.test(bareWord(word.text))) {
      const at = place.get(other);
      const beside = (step) => {
        const near = words[i + step];
        return !near || place.get(pairs.get(near)) === at + step;
      };
      if (!beside(-1) || !beside(1)) return;
    }
    helped = swapWord(word, other.text) || helped;
  });
  return helped;
}

function hasBlanks(lines) {
  return lines.some((line) => line.words.some((w) => w.text.includes("*")));
}

/** Where two other libraries agree on a word, theirs is taken; true if any was. */
function outvote(lines, second, third) {
  const a = matchWords(lines, second);
  const b = matchWords(lines, third);
  if (a.share < 0.6 || b.share < 0.6) return false;
  let helped = false;
  for (const word of lines.flatMap((line) => line.words)) {
    const [one, two] = [a.pairs.get(word)?.text, b.pairs.get(word)?.text];
    if (!one || !two || two.includes("*")) continue;
    if (bareWord(one) === bareWord(two) && bareWord(two) !== bareWord(word.text)) {
      helped = swapWord(word, two) || helped;
    }
  }
  return helped;
}

/** Changes a word but keeps the punctuation around it; false if it can't. */
function swapWord(word, other) {
  const core = other.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}']+$/gu, "");
  if (/\s/.test(core) || (word.text.includes("*") && core.length < 3)) return false;
  const [, before, after] = word.text.match(/^([^\p{L}\p{N}*]*).*?([^\p{L}\p{N}*]*)$/u);
  word.text = before + core + after;
  return true;
}
