// Candidate ranking. Data and lookups live in read_data.js.
// English: with en_ngrams.json, P(word | the last 1-2 words) by Witten-Bell
// backoff (see en_p below); without it lam * P(word | previous word) +
// (1 - lam) * P(word). Settings come from tune_en_rank.py. Chinese has its
// own scoring and whole-phrase conversion: see the Chinese section below.
//
// English returned list: slot 1 = best word with exactly the typed code, then the other
// exact words and the N_LONGER best longer words (score / N), sorted together.
import {
  en_code, en_lookup, en_next, en_next_keys, en_next_sum, en_uni, en_uni_total,
  en_order, en_ctx_total, en_ctx_next, en_ctx_next_keys,
  build_zh_index, zh_exact_words, zh_code_is, zh_code_starts, zh_lookup, zh_next, zh_next_keys, zh_next_sum, zh_right_codes, zh_count, zh_uni_total,
} from "./read_data.js";

const N_LONGER = 5; // longer words shown (raised from 3, which tune_en_rank.py found best for English)
// Chinese keys collide far more than English, so when the keys so far match no
// whole word (an unfinished syllable such as ㄍㄨㄛ without a tone), every
// candidate is a longer word: show many, for the expanded list to page through.
const ZH_N_PREFIX = 45; // 3 pages of the expanded list

function order(exact_list, prefix_list, longer = N_LONGER) {
  exact_list.sort((a, b) => b[1] - a[1]);
  prefix_list.sort((a, b) => b[1] - a[1]);
  const options = exact_list.length ? [exact_list[0][0]] : [];
  const rest = [...exact_list.slice(1), ...prefix_list.slice(0, longer)].sort((a, b) => b[1] - a[1]);
  for (const [w] of rest) options.push(w);
  return options;
}

// ---------------------------------------------------------------- English
//
// With en_ngrams.json, a word's score is its probability after the last
// words typed, by Witten-Bell backoff from the longest context seen:
//   P(w | h) = (n(h, w) + EN_WB * t(h) * P(w | shorter h)) / (n(h) + EN_WB * t(h))
// n(h) = times context h was seen, t(h) = different words seen after it,
// starting from P(w) = word count / total. A context seen often with few
// different followers ("thank" -> you) is trusted a lot; a rare one or one
// followed by anything ("the") falls back on the shorter context and word
// counts. This replaces the fixed lam: the weight now depends on the evidence.
//
// Phrase prediction: with nothing typed, the best next words are extended
// while the following word is likely enough (P >= EN_PHRASE_MIN), e.g.
// "don't know" after "I", "you very much" after "thank". A phrase scores its
// words' probabilities multiplied; tapping it types the whole phrase.
const EN_WB = 0.5; // backoff strength (tune_en_rank.py --score wb --wb ...)
const EN_PHRASE_MIN = 0.2; // (tune_en_rank.py --phrase-min ...)
const EN_PHRASE_WORDS = 3; // longest phrase
const EN_PHRASE_FROM = 8; // best next words tried as phrase starts
const EN_N_NEXT = 12; // suggestions with nothing typed (the expanded list holds 12)

const en_key = (w) => (w === "<s>" ? w : w.toLowerCase().replace(/\.$/, ""));

// Contexts of the history, shortest first, while each one has data.
function en_contexts(hist) {
  const out = [];
  for (let k = 1; k <= Math.min(en_order - 1, hist.length); k++) {
    const ctx = hist.slice(-k).join(" ");
    const t = en_ctx_total(ctx);
    if (!t) break;
    out.push({ ctx, n: t[0], t: t[1], map: null });
  }
  return out;
}

function en_p(w, ctxs) {
  let p = (en_uni.get(w) ?? 0) / en_uni_total;
  for (const c of ctxs) {
    c.map ??= new Map(en_ctx_next(c.ctx));
    p = ((c.map.get(w) ?? 0) + EN_WB * c.t * p) / (c.n + EN_WB * c.t);
  }
  return p;
}

// Phrases starting with the best next words: [[phrase, score], ...].
function en_phrases(hist, firsts) {
  const out = [];
  for (const [w1, p1] of firsts.slice(0, EN_PHRASE_FROM)) {
    const words = [w1];
    let p = p1, h = [...hist, en_key(w1)];
    while (words.length < EN_PHRASE_WORDS) {
      const ctxs = en_contexts(h);
      if (ctxs.length < 1) break;
      let best = null;
      for (const [w] of en_ctx_next(ctxs.at(-1).ctx).slice(0, 5)) {
        const q = en_p(w, ctxs);
        if (!best || q > best[1]) best = [w, q];
      }
      if (!best || best[1] < EN_PHRASE_MIN) break;
      words.push(best[0]);
      p *= best[1];
      h = [...h, en_key(best[0])];
    }
    if (words.length > 1) out.push([words.join(" "), p]);
  }
  return out;
}

// prev: previous word ("" or "<s>" at the start of a sentence); seq: keys typed;
// hist: the last words before the cursor, oldest first, starting with "<s>"
// when the sentence (or clause) starts there (main.js en_history).
export function en_rank(prev, seq, hist = null, N = 8, lam = 0.7) {
  if (prev == "") prev = "<s>";
  if (!en_ctx_total("<s>")) return en_rank_bigram(prev, seq, N, lam);
  hist = (hist?.length ? hist : [prev]).map(en_key);
  const ctxs = en_contexts(hist);
  const cand = new Set();
  if (seq) for (const [w] of en_lookup(seq)) cand.add(w);
  for (const c of ctxs) for (const [w] of seq ? en_ctx_next_keys(c.ctx, seq) : en_ctx_next(c.ctx)) cand.add(w);

  const exact_list = [], prefix_list = [];
  for (const w of cand) {
    const v = en_p(w, ctxs);
    if (seq && en_code(w) == seq) exact_list.push([w, v]);
    else prefix_list.push([w, v / N]);
  }
  if (seq) return order(exact_list, prefix_list);
  prefix_list.sort((a, b) => b[1] - a[1]);
  const firsts = prefix_list.slice(0, EN_PHRASE_FROM).map(([w, v]) => [w, v * N]);
  for (const [ph, v] of en_phrases(hist, firsts)) prefix_list.push([ph, v / N]);
  return order([], prefix_list, EN_N_NEXT);
}

// Without en_ngrams.json: score = lam * P(word | previous word) + (1 - lam) * P(word).
function en_rank_bigram(prev, seq, N, lam) {
  const values = seq == "" ? [] : en_lookup(seq);
  const next = seq == "" ? en_next(prev) : en_next_keys(prev, seq);
  const nt = en_next_sum(prev);
  const l = nt ? lam : 0; // no bigram data for prev -> word counts only

  const val_map = new Map();
  for (const [k, v] of values) val_map.set(k, ((1 - l) * v) / en_uni_total);
  for (const [k, v] of next) {
    const base = val_map.get(k) ?? ((1 - l) * (en_uni.get(k) ?? 0)) / en_uni_total;
    val_map.set(k, base + (l * v) / nt);
  }

  const exact_list = [], prefix_list = [];
  for (const [k, v] of val_map) {
    if (en_code(k) == seq) exact_list.push([k, v]);
    else prefix_list.push([k, v / N]);
  }
  return order(exact_list, prefix_list);
}

// ---------------------------------------------------------------- Chinese
//
// Typed syllables are converted as a whole: every way of splitting them into
// dictionary words is scored, and the best split (Viterbi) is slot 1, so a
// whole phrase like 我想去台北 can be typed before choosing. The other slots
// hold whole-span words, longer words (predictions) and words that cover only
// the first syllables; picking one of those commits it and keeps the rest of
// the syllables for the next choice (main.js uses zh_span for that).
//
// Word score (a probability, not normalised across kinds; only the ranking matters):
//   P(w)    = (count + 1) / total                       dictionary frequency
//           + USER_W * u / (u + 1)                      u = times this user committed w
//   first word only, given the committed text before it:
//   ctx(w)  = max over tails t (dictionary words ending the text, up to 4 chars):
//             count(t + w) / (count(t) + 1 + sum of counts of words starting with t)
//             i.e. how often t is the start of the word t+w rather than anything else
//           + USER_BI * n(prev, w) / (n(prev) + 1)      this user's own word pairs
//   with word pairs (zh_next.json, from Tatoeba sentences), P(w) for a word
//   after `prev` becomes (1 - lam) * P(w) + lam * n(prev, w) / n(prev, *)
//   when prev was seen in the corpus; prev = "<s>" at the start of a run of
//   Chinese text, else the last word of the committed text.
//   score   = a * P(w) + ctx(w), with a = the share of t that stands alone,
//             so after 電 the word-finish 腦 (電腦) beats 惱, but after 的 a rare
//             finish like 士 (的士) cannot beat 是.
// Context stops at anything that is not a Chinese character (punctuation, English).
import {
  zh_user_count, zh_user_next, zh_user_last, zh_learn, zh_known, zh_corpus_next, zh_lam,
} from "./read_data.js";

const USER_W = 0.05; // a word picked once ranks with the most common words of its sound
const USER_BI = 0.3;
const MAX_WORD = 8; // syllables in the longest word looked up
const MAX_ALTS = 16; // codes tried per span (keys like ㄛ/ㄜ/ㄝ give several)
const PARTIAL = 12; // first-part words offered after the whole-phrase ones
const BEAM = 4; // conversions kept per syllable (each ends in a different word)
const HAN = /[㐀-鿿豈-﫿]/;

const p_word = (w) => (zh_count(w) + 1) / zh_uni_total + (zh_user_count(w) ? (USER_W * zh_user_count(w)) / (zh_user_count(w) + 1) : 0);

// P(w) after prev: dictionary + corpus word pairs + this user's word pairs.
function p_next(w, prev) {
  const cn = zh_corpus_next(prev);
  let p = cn.total && zh_lam ? (1 - zh_lam) * p_word(w) + (zh_lam * (cn.map.get(w) ?? 0)) / cn.total : p_word(w);
  const un = prev !== "<s>" ? zh_user_next(prev) : null;
  const u = un?.map.get(w);
  if (u) p += (USER_BI * u) / (un.total + 1);
  return p;
}

// Most likely split of Chinese characters into dictionary words (word counts only).
function han_split(chars) {
  const n = chars.length, best = [{ lp: 0, i: 0 }];
  for (let j = 1; j <= n; j++) {
    best[j] = { lp: -Infinity, i: j - 1 };
    for (let i = Math.max(0, j - MAX_WORD); i < j; i++) {
      const w = chars.slice(i, j).join("");
      if (j - i > 1 && !zh_known(w)) continue;
      const lp = best[i].lp + Math.log((zh_count(w) + (zh_known(w) ? 1 : 0.5)) / zh_uni_total);
      if (lp > best[j].lp) best[j] = { lp, i };
    }
  }
  const out = [];
  for (let j = n; j > 0; j = best[j].i) out.unshift(chars.slice(best[j].i, j).join(""));
  return out;
}

// The word before the cursor, for word pairs: "<s>" after non-Chinese text.
function prev_word(text) {
  const tail = han_tail(text, MAX_WORD);
  if (!tail.length) return "<s>";
  const last = zh_user_last();
  if (last && text.endsWith(last)) return last;
  return han_split(tail).at(-1);
}

// Chinese characters at the end of the committed text, up to max.
function han_tail(text, max) {
  const chars = [...text], out = [];
  for (let i = chars.length - 1; i >= 0 && out.length < max && HAN.test(chars[i]); i--) out.unshift(chars[i]);
  return out;
}

// Longest ending of the committed text (up to max chars) that starts a known phrase.
export function zh_context(text, max = 4) {
  const chars = han_tail(text, max);
  for (let n = chars.length; n > 0; n--) {
    const left = chars.slice(-n).join("");
    if (zh_next(left).length) return left;
  }
  return "";
}

// Context of the committed text, for scoring the word typed next.
function make_ctx(text) {
  build_zh_index();
  const chars = han_tail(text, 4);
  const tails = [];
  for (let n = chars.length; n > 0; n--) {
    const t = chars.slice(-n).join("");
    if (!zh_known(t) || !zh_next(t).length) continue; // the tail has to be a word to start a longer one
    tails.push({ t, den: zh_count(t) + 1 + zh_next_sum(t) });
  }
  const one = tails.find((x) => [...x.t].length === 1);
  const a = one ? (zh_count(one.t) + 1) / one.den : 1;
  const prev = prev_word(text);
  const unext = prev !== "<s>" ? zh_user_next(prev) : null;
  const finish = new Map(); // right -> best count(t + right) / den
  const fcount = (t, w) => {
    for (const [r, c] of zh_next(t)) if (r === w) return c;
    return -1;
  };
  return {
    tails, a, prev, unext,
    ctx(w) {
      let v = finish.get(w);
      if (v === undefined) {
        v = 0;
        for (const { t, den } of tails) {
          const c = zh_known(t + w) ? zh_count(t + w) : fcount(t, w);
          if (c >= 0) v = Math.max(v, (c + 1) / den);
        }
        finish.set(w, v);
      }
      return v;
    },
    score(w) {
      return a * p_next(w, prev) + this.ctx(w);
    },
  };
}

// One code (or a list of alternatives) as syllables: [Set(codes), ...] and
// whether the last one is unfinished (no tone yet). Every finished syllable
// ends in a tone letter a-e, or in the ? wildcard.
function syllables(seqs) {
  let syls = null, open = false;
  for (const s of seqs) {
    const parts = s.match(/\d+[a-e]|\d+\*/g) ?? [];
    const rest = s.slice(parts.join("").length);
    if (rest) parts.push(rest);
    if (!syls) {
      syls = parts.map(() => new Set());
      open = !!rest;
    }
    if (parts.length !== syls.length) continue;
    parts.forEach((p, i) => syls[i].add(p));
  }
  return { syls: (syls ?? []).map((x) => [...x]), open };
}

function product(lists) {
  let out = [""];
  for (const l of lists) {
    out = out.flatMap((s) => l.map((a) => s + a));
    if (out.length > MAX_ALTS) return null;
  }
  return out;
}

// Words for syllables i..j-1: {word: true}. An unfinished last syllable
// matches any word whose code starts with what was typed.
function span_words(syls, open, i, j, cache) {
  const id = i + "," + j;
  let r = cache.get(id);
  if (r) return r;
  r = new Set();
  const codes = product(syls.slice(i, j));
  if (codes) {
    const n = j - i;
    for (const c of codes) {
      if (open && j === syls.length) {
        let taken = 0;
        for (const [w] of zh_lookup(c)) {
          if ([...w].length !== n) continue;
          r.add(w);
          if (++taken >= 30) break;
        }
      } else for (const w in zh_exact_words(c) ?? {}) r.add(w);
    }
  }
  cache.set(id, r);
  return r;
}

// Continuations of the committed text (rest of a word started there) that
// type as syllables 0..j-1, e.g. 板印象 after 刻 for ㄅㄢˇ ㄧㄣˋ ㄒㄧㄤˋ.
function finish_words(ctx, syls, open, j) {
  const out = new Set();
  const codes = product(syls.slice(0, j));
  if (!codes) return out;
  for (const { t } of ctx.tails)
    for (const c of codes)
      for (const [w] of zh_next_keys(t, c))
        if ([...w].length === j && zh_right_codes(t, w).some((rc) => (open && j === syls.length ? zh_code_starts(rc, c) : zh_code_is(rc, c))))
          out.add(w);
  return out;
}

// Best split of the syllables into words. Returns {words, lp} or null.
// Keeps the BEAM best conversions ending in different words at each syllable,
// since the next word's score depends on the word before it.
function convert(ctx, syls, open, cache) {
  const n = syls.length;
  const beams = [[{ lp: 0, words: [] }]];
  for (let j = 1; j <= n; j++) {
    const by_last = new Map();
    for (let i = Math.max(0, j - MAX_WORD); i < j; i++) {
      if (!beams[i]?.length) continue;
      const cand = new Set(span_words(syls, open, i, j, cache));
      if (i === 0) for (const w of finish_words(ctx, syls, open, j)) cand.add(w);
      for (const from of beams[i])
        for (const w of cand) {
          const p = i === 0 ? ctx.score(w) : p_next(w, from.words.at(-1));
          const lp = from.lp + Math.log(p);
          const b = by_last.get(w);
          if (!b || lp > b.lp) by_last.set(w, { lp, words: [...from.words, w] });
        }
    }
    beams[j] = [...by_last.values()].sort((x, y) => y.lp - x.lp).slice(0, BEAM);
  }
  return beams[n][0] ?? null;
}

// Words of the last conversion, so learning can record each word of a
// committed phrase rather than the phrase as one new word.
let last_paths = new Map();

// text: committed text so far; seq: keys typed, as one code or a list of
// alternative codes (e.g. Ø+ㄧㄚ+.1 is both ㄧ and ㄧㄞ). Codes may hold
// wildcards (the ? key), so one code can match words of many readings.
export function zh_rank(text, seq, N = 8) {
  build_zh_index();
  const seqs = (Array.isArray(seq) ? seq : [seq]).filter((s) => s);
  const ctx = make_ctx(text);
  last_paths = new Map();

  if (!seqs.length) { // nothing typed: what may come next
    const m = new Map();
    for (const { t } of ctx.tails) for (const [w] of zh_next(t).slice(0, 60)) m.set(w, ctx.score(w));
    for (const [w] of ctx.unext?.list.slice(0, 30) ?? []) m.set(w, ctx.score(w));
    for (const [w] of zh_corpus_next(ctx.prev).list.slice(0, 30)) m.set(w, ctx.score(w));
    return [...m].sort((a, b) => b[1] - a[1]).map(([w]) => w);
  }

  const { syls, open } = syllables(seqs);
  const n = syls.length;
  const cache = new Map();
  const scored = new Map(); // word -> score, for every kind below
  const add = (list, w, v) => {
    if (scored.has(w)) return;
    scored.set(w, v);
    list.push([w, v]);
  };

  // 1. The best conversion of all the syllables.
  const path = n ? convert(ctx, syls, open, cache) : null;
  const head = [];
  if (path) {
    const s = path.words.join("");
    last_paths.set(s, path.words);
    add(head, s, Infinity);
  }

  // 2. Words covering all the syllables, and longer words starting with them.
  const exact_list = [], longer_list = [];
  for (const w of span_words(syls, open, 0, n, cache)) add(exact_list, w, ctx.score(w));
  for (const w of finish_words(ctx, syls, open, n)) add(exact_list, w, ctx.score(w));
  const prefix_only = open && n === 1 && !exact_list.length;
  const longer = prefix_only ? ZH_N_PREFIX : N_LONGER;
  const codes = product(syls) ?? seqs;
  const lm = new Map();
  for (const c of codes) {
    let taken = 0;
    for (const [w] of zh_lookup(c)) {
      if (taken >= longer * 3) break;
      if ([...w].length <= n || scored.has(w) || lm.has(w)) continue;
      lm.set(w, ctx.score(w) / N);
      taken++;
    }
    for (const { t } of ctx.tails)
      for (const [w] of zh_next_keys(t, c)) if ([...w].length > n && !scored.has(w) && !lm.has(w)) lm.set(w, ctx.score(w) / N);
  }
  for (const [w, v] of [...lm].sort((a, b) => b[1] - a[1]).slice(0, longer)) longer_list.push([w, v]);
  exact_list.sort((a, b) => b[1] - a[1]);
  const whole = [...exact_list, ...longer_list].sort((a, b) => b[1] - a[1]).map(([w]) => w);

  // 3. Words covering only the first syllables, longest first; each best
  //    with the rest of the syllables converted after it.
  const part = [];
  for (let k = Math.min(n - 1, MAX_WORD); k >= 1; k--) {
    const ws = new Set([...span_words(syls, open, 0, k, cache), ...finish_words(ctx, syls, open, k)]);
    const list = [...ws].map((w) => [w, ctx.score(w)]).sort((a, b) => b[1] - a[1]);
    for (const [w, v] of list.slice(0, k === 1 ? PARTIAL : 4)) if (!scored.has(w)) add(part, w, v);
  }

  const out = head.map(([w]) => w);
  for (const w of whole) if (!out.includes(w)) out.push(w);
  for (const [w] of part.slice(0, PARTIAL + 8)) out.push(w);
  return out;
}

// Syllables a candidate uses up: its length, or all of them for a longer word.
export function zh_span(word, n_syllables) {
  return Math.min([...word].length, n_syllables);
}

// Learn from a committed candidate. Call once per commit, before the text changes.
export function zh_commit(word, text) {
  const prev = prev_word(text);
  zh_learn(last_paths.get(word) ?? [word], prev === "<s>" ? "" : prev);
}
