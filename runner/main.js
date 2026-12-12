import {
  en_layouts, zh_layouts, zh_groups, zh_vowels, zh_vowel_by_code, zh_vowel_fallback, zh_tones,
  zh_quote_cycles, ZH_NO_INITIAL, ZH_WILD, zh_wild, EN_NO_CAPITAL_AFTER, EN_TITLES, SYM,
  menu_bars,
} from "./maps.js";
import { en_rank, zh_rank, zh_span, zh_commit } from "./ranker.js";
import { clear_filter_cache, zh_has_prefix } from "./read_data.js";
import { create_sync, random_room, normalize_room } from "./sync.js";

const SLOTS = 5; // candidate buttons "00".."04"
const ALL_SLOTS = 15; // expanded list: candidates on all 3 rows

const st = {
  lang: "en", // "en" | "zh"
  mode: "main", // "main" | "fn" | "opt" | "export" | "phrases" | "punc" | "number" | "ts" | "ts_consonant" | "ts_vowel"
  text: "", // committed text before the cursor
  after: "", // committed text after the cursor
  en_buf: "", // English: key digits of the word being typed
  zh_done: [], // Chinese: finished syllables of the word being typed
  zh_cur: {}, // Chinese: syllable being typed {group, initial, ini_label, vowel, coda, tone, wild}
  cands: [],
  page: 0,
  expanded: false, // "…" opened: candidates cover the keys
  xpage: 0, // page of the expanded list
  sel: 0, // highlighted candidate (arrow keys move it; Space takes it)
  sel_moved: false, // the arrows moved the highlight since the list changed
  just_done: false, // a word was just finished: the arrows browse the next-word suggestions
  caps: 0, // 0 lower, 1 Title (next word only), 2 SCREAMING (stays)
  tap: null, // multi-tap character not yet confirmed {id, base, variants, i}
  list: null, // null | "bullet" | "number": every line starts with "• " or "1. ", "2. " ...
  ppage: 0, // page of the Common Phrases menu
  edit_pick: false, // Common Phrases: ✎ was pressed, the next phrase tapped is edited
  input: null, // typing an answer (Find, Replace with, a phrase): {kind, prompt, stash, ...}
  selection: null, // [start, end] of text selected in the box (Opt and Export use it), or null
};

const $ = (id) => document.getElementById(id);
const K = (label, act, val, off = false) => ({ label, act, val, off });
const chars = (s) => [...s];

// ------------------------------------------------------------ text helpers

function delete_last_char() {
  st.text = chars(st.text).slice(0, -1).join("");
  clear_filter_cache();
}

// Backspace with nothing being typed: an English word before the cursor
// (with the space after it) goes as a whole; anything else, like a Chinese
// character or punctuation, goes one character at a time. This depends on
// the text, not the current language, so mixed text works either way.
const EN_WORD_END = /[A-Za-z][A-Za-z'\-]*\.? ?$/;
function delete_back() {
  const m = st.text.match(EN_WORD_END);
  if (m && (m.index === 0 || !/[A-Za-z0-9]/.test(st.text[m.index - 1]))) {
    st.text = st.text.slice(0, m.index);
    clear_filter_cache();
  } else delete_last_char();
}

// ------------------------------------------------------------ lists

// Bullets or numbers on every line. The prefixes are real text (copy keeps
// them), and are put back after every change, so a new line gets one and the
// numbers follow the lines. LIST_STRIP finds a prefix at the end of the text.
const LIST_HEAD = { bullet: /^•[ \t]?/, number: /^\d+\.[ \t]?/ };
const LIST_STRIP = { bullet: /(^|\n)•$/, number: /(^|\n)\d+\.$/ };
const list_prefix = (kind, n) => (kind === "bullet" ? "• " : kind === "number" ? n + ". " : "");

// Take each line's `from` prefix off and put a `to` prefix on, keeping the
// cursor on the same character (or right after the prefix).
function relist(from, to) {
  const lines = (st.text + st.after).split("\n");
  const pos = st.text.length;
  let start = 0, out = [], cursor = 0;
  lines.forEach((line, i) => {
    const cut = from ? (line.match(LIST_HEAD[from])?.[0].length ?? 0) : 0;
    const pre = list_prefix(to, i + 1), next = pre + line.slice(cut);
    if (pos >= start && pos <= start + line.length)
      cursor = out.join("\n").length + (i ? 1 : 0) + pre.length + Math.max(0, pos - start - cut);
    out.push(next);
    start += line.length + 1;
  });
  const full = out.join("\n");
  if (full === st.text + st.after) return;
  st.text = full.slice(0, cursor);
  st.after = full.slice(cursor);
  clear_filter_cache();
}

function toggle_list(kind) {
  st.tap = null;
  const to = st.list === kind ? null : kind; // the other kind is replaced
  relist(st.list, to);
  st.list = to;
}

// Backspace right after a line's prefix: join the line to the one above
// (the prefix goes with the line break). On the first line it does nothing.
function list_back() {
  if (!st.list) return false;
  const line = st.text.slice(st.text.lastIndexOf("\n") + 1);
  const head = line.match(LIST_HEAD[st.list])?.[0];
  if (head === undefined || head !== line) return false;
  if (st.text.length > line.length) st.text = st.text.slice(0, -line.length - 1);
  clear_filter_cache();
  return true;
}

// The text without list prefixes (for the counter).
function list_free(text) {
  return st.list ? text.split("\n").map((l) => l.replace(LIST_HEAD[st.list], "")).join("\n") : text;
}

function last_token() {
  const m = st.text.match(/(\S+)\s*$/);
  return m ? m[1] : "";
}

// Start of text, after a newline, or after . ! ? … (except "Mr." and the like).
function at_sentence_start() {
  let t = st.text.replace(/[ \t]+$/, "");
  if (st.list) t = t.replace(LIST_STRIP[st.list], "$1").replace(/[ \t]+$/, "");
  if (t === "" && st.input) return false; // an answer (Find ...) starts as typed, not with a capital
  if (t === "" || t.endsWith("\n")) return true;
  const last = last_token();
  if (/[!?…。！？]$/.test(last)) return true;
  return last.endsWith(".") && !EN_TITLES.has(last.slice(0, -1).toLowerCase());
}

// Capitalize the next English word? Sentence start, and after Mr./Mrs./Ms./Dr.
function en_title_next() {
  if (at_sentence_start()) return true;
  const last = last_token();
  return last.endsWith(".") && !EN_NO_CAPITAL_AFTER.has(last.slice(0, -1).toLowerCase());
}

function en_case(word) {
  if (st.caps === 2) return word.toUpperCase();
  if (st.caps === 1 || en_title_next()) return word.charAt(0).toUpperCase() + word.slice(1);
  return word;
}

// Previous word for en_rank: "<s>" at a sentence start, else the last word
// without punctuation around it ("Mr." keeps its period).
function en_prev() {
  if (at_sentence_start()) return "<s>";
  const last = last_token();
  if (last.endsWith(".") && EN_TITLES.has(last.slice(0, -1).toLowerCase())) return last;
  return last.replace(/^[^A-Za-z']+/, "").replace(/[^A-Za-z'\-]+$/, "");
}

// Last words before the cursor for en_rank's longer contexts, oldest first,
// as get_sequences.py counted them: "<s>" first when a sentence or clause
// (after , ; : or anything but letters) starts within them. "Mr." -> "Mr".
const EN_TITLE_DOT = new RegExp("\\b(" + [...EN_TITLES].join("|") + ")\\.", "gi");
function en_history(n = 3) {
  if (at_sentence_start()) return ["<s>"];
  const t = st.text.slice(-300).replace(EN_TITLE_DOT, "$1");
  const words = t.match(/[A-Za-z'\- ]*$/)[0].split(" ").map((w) => w.replace(/^['-]+|-+$/g, "")).filter((w) => w);
  return ["<s>", ...words].slice(-n);
}

// ------------------------------------------------------------ Chinese syllables

function zh_stage(c) {
  if (!c.group && !c.initial) return "consonant";
  if (!c.initial) return "member";
  if (!c.vowel) return "vowel";
  if (!c.coda && zh_vowel_by_code[c.vowel].codas) return "coda";
  return "tone"; // after a coda, or after Ø/ㄦ (ㄭ)
}

// Alternative codes of one (possibly unfinished) syllable.
function zh_syllable_codes(c) {
  const head = c.initial ?? c.group ?? "";
  if (c.wild) return [head + ZH_WILD]; // ? key: any final, any tone
  if (!c.vowel) return [head];
  let rests = [c.vowel];
  if (c.coda) {
    rests = [zh_vowel_fallback[c.vowel][c.coda]];
    if (c.initial === ZH_NO_INITIAL && c.vowel === "2" && c.coda === "1") rests = ["61", "21"]; // ㄧ or ㄧㄞ (崖)
  }
  return rests.map((r) => head + r + (c.tone ?? ""));
}

function zh_composing() {
  return st.zh_done.length > 0 || Object.keys(st.zh_cur).length > 0;
}

// Every code the typed syllables can stand for.
function zh_seqs() {
  let seqs = [""];
  for (const c of [...st.zh_done, st.zh_cur]) {
    const alts = zh_syllable_codes(c);
    seqs = seqs.flatMap((s) => alts.map((a) => s + a));
  }
  return seqs.filter((s) => s);
}

// Zhuyin of each final code ("61" -> ㄧ, "34" -> ㄨㄤ), from the vowel table.
const ZH_FINAL = {};
for (const v of zh_vowels.flat()) {
  if (v === zh_wild) continue;
  ZH_FINAL[v.code] = v.label;
  v.codas?.forEach((label, i) => {
    const code = zh_vowel_fallback[v.code][i + 1];
    // the key's own cell, not a fallback (every cell of the ㄩ key is a real final)
    if (code === v.code + (i + 1) || v.code === "4") ZH_FINAL[code] = label;
  });
}
ZH_FINAL["21"] = "ㄧㄞ";
const LABIAL = new Set(["11", "12", "13", "14"]); // ㄅㄆㄇㄈ take ㄛ; others take ㄜ
const SIBILANT = new Set(["41", "42", "43", "51", "52", "53", "54"]); // ㄓㄔㄕㄖㄗㄘㄙ (+ㄭ)
const FINAL_CODE = Object.fromEntries(Object.entries(ZH_FINAL).map(([code, label]) => [label, code]));

// Does the dictionary have a syllable with this initial and final (any tone,
// or the given one)? Finals vary in length, so the tone letter ends the match.
function zh_syllable_exists(initial, final, tone) {
  return [...(tone ?? "abcde")].some((t) => zh_has_prefix(initial + final + t));
}

// How a final reads after a given initial: ㄛ/ㄜ/ㄝ and Ø/ㄦ narrow to one.
function final_label(code, initial) {
  if (code === "5") return LABIAL.has(initial) ? "ㄛ" : initial === ZH_NO_INITIAL ? "ㄛ/ㄜ/ㄝ" : "ㄜ";
  if (code === "9") return SIBILANT.has(initial) ? "Ø" : initial === ZH_NO_INITIAL ? "ㄦ" : "Ø/ㄦ";
  return ZH_FINAL[code] ?? "?";
}

// What the typed keys spell, showing only readings that exist. The keys
// ㄐㄗ, ㄛ/ㄜ/ㄝ, Ø/ㄦ and ㄧ/ㄧㄞ stand for more than one sound; the rest of the
// syllable (or the data) picks one, e.g. ㄐㄗ + ㄧ + ˋ shows ㄐㄧˋ.
function zh_syllable_label(c) {
  if (!c.initial) return c.group ? zh_groups[c.group - 1].label + "…" : ""; // group picked, consonant not yet
  const tone = c.tone ? zh_tones.find(([, t]) => t === c.tone)[0] : "";
  let ini = c.ini_label === "Ø" ? "" : c.ini_label;
  if (c.wild) return (ini || "Ø") + "?"; // consonant only, typed with the ? key
  if (!c.vowel) return ini;
  let finals = zh_syllable_codes(c).map((code) => code.slice(c.initial.length, code.length - (c.tone ? 1 : 0)));
  if (finals.length > 1) { // keep the spellings the dictionary has
    const real = finals.filter((f) => zh_syllable_exists(c.initial, f, c.tone));
    if (real.length) finals = real;
  }
  let fin = finals.map((f) => (final_label(f, c.initial) === "Ø" ? "" : final_label(f, c.initial))).join("/"); // ㄓ, not ㄓㄭ
  if (ini.length === 2) ini = /^[ㄧㄩ]/.test(fin) ? ini[0] : ini[1]; // ㄐㄑㄒ before ㄧ ㄩ, else ㄗㄘㄙ
  return ini + fin + tone;
}

function zh_back() {
  const c = st.zh_cur;
  if (c.coda) delete c.coda;
  else if (c.vowel) delete c.vowel;
  else if (c.initial) { delete c.initial; delete c.ini_label; }
  else if (c.group) delete c.group;
  else if (st.zh_done.length) {
    st.zh_cur = st.zh_done.pop();
    delete st.zh_cur.tone;
    delete st.zh_cur.wild; // back to the vowel keys, ? included
  }
}

// ------------------------------------------------------------ layouts

// Chinese keys also list, small on a second line, the other sounds they lead
// to: ㄅ over ㄆ·ㄇ·ㄈ for a consonant group, ㄛ/ㄜ/ㄝ over ㄟ·ㄡ·ㄣ·ㄥ for a vowel.
const ZH_GROUP_SUB = Object.fromEntries(zh_groups.map((g) => {
  const ms = g.members.map(([m]) => m).filter((m) => m !== "Ø");
  const all = [...ms.map((m) => m[0]), ...ms.map((m) => m.slice(1))].join(""); // ㄐㄑㄒ then ㄗㄘㄙ
  return [g.code, [...new Set(all)].filter((ch) => !g.label.includes(ch)).join("·")];
}));

// Labels after a consonant is picked only show what exists with it: the vowel
// key's own sound narrows (ㄅ: ㄛ, ㄓ: Ø), and the list and coda keys drop
// finals the dictionary never has with that consonant (ㄧㄞ outside 崖).
const real_final = (part, initial) => !FINAL_CODE[part] || zh_syllable_exists(initial, FINAL_CODE[part]);

// The finals a vowel key leads to, in full: ㄨㄛ -> ㄨㄟ·ㄨ·ㄨㄣ·ㄨㄥ.
function vowel_sub(v, initial) {
  if (!v.codas) return "";
  const out = [];
  for (const part of v.codas.flatMap((c) => c.split("/")))
    if (part !== v.label && !out.includes(part) && real_final(part, initial)) out.push(part);
  return out.join("·");
}
// A vowel key that leads to nothing with this consonant is greyed out (ㄅ + ㄩ).
const vowel_key = (initial) => (v) => {
  if (v === zh_wild) return K(v.label, "zh_wild", null);
  const sub = vowel_sub(v, initial);
  const off = !sub && !zh_syllable_exists(initial, v.code);
  return { ...K(final_label(v.code, initial), "zh_vowel", v.code, off), sub };
};

// A coda key such as ㄧ/ㄧㄞ keeps only the readings that exist.
function coda_label(label, initial) {
  const parts = label.split("/");
  if (parts.length < 2) return label;
  const real = parts.filter((p) => real_final(p, initial));
  return (real.length ? real : parts).join("/");
}

function main_layout() {
  if (st.lang === "en") {
    const l = en_layouts.main.map((row) => [...row]);
    if (st.en_buf) l[0][0] = K("'-", "key", "-"); // inside a word, Fn types ' or -
    return l;
  }
  const c = st.zh_cur, stage = zh_stage(c), BS = K(SYM.bs, "bs");
  const groups = zh_groups.map((g) => ({ ...K(g.label, "zh_group", g.code), sub: ZH_GROUP_SUB[g.code] }));
  const tones = zh_tones.map(([label, t]) => K(label, "zh_tone", t));
  switch (stage) {
    case "consonant":
      return [[K(SYM.fn, "fn"), K(SYM.space, "space"), K(SYM.punc, "punc"), K("Ø", "zh_initial", [ZH_NO_INITIAL, "Ø"]), BS], groups];
    case "member": {
      const g = zh_groups[c.group - 1];
      groups[c.group - 1] = { ...groups[c.group - 1], on: true };
      return [[...g.members.map(([label, code]) => K(label, "zh_initial", [code, label])), BS], groups];
    }
    case "vowel":
      return [
        [...zh_vowels[0].map(vowel_key(c.initial)), BS],
        zh_vowels[1].map(vowel_key(c.initial)),
      ];
    default: { // coda or tone
      const v = zh_vowel_by_code[c.vowel];
      const codas = [0, 1, 2, 3].map((i) =>
        v.codas ? K(coda_label(v.codas[i], c.initial), "zh_coda", String(i + 1), stage === "tone") : K("", "none", null, true));
      return [[...codas, BS], tones];
    }
  }
}

// English letter labels show the Caps state: abcd, Abcd (next word), ABCD (locked).
function caps_label(label) {
  if (st.caps === 2) return label.toUpperCase();
  if (st.caps === 1) return label.charAt(0).toUpperCase() + label.slice(1).toLowerCase();
  return label.toLowerCase();
}

function with_caps(lay) {
  if (st.lang !== "en") return lay;
  return lay.map((row) => row.map((key) => {
    if (key.act === "key" && key.val !== "-" || key.act === "letter" || key.act === "mode" && key.val === "ts")
      return { ...key, label: caps_label(key.label) };
    if (key.act === "caps") return { ...key, label: st.caps === 2 ? SYM.caps_lock : SYM.caps, on: st.caps > 0 };
    return key;
  }));
}

function layout() {
  if (st.mode === "main") return with_caps(main_layout());
  if (st.mode === "phrases") return phrase_layout();
  let lay = with_caps((st.lang === "en" ? en_layouts : zh_layouts)[st.mode]);
  if (st.input && st.mode === "fn") lay = lay.map((row) => row.map((k) => INPUT_KEYS[k.act] ?? k)); // ↵ ✓, ⌧ cancel
  return lay.map((row) => row.map(resolve));
}

// ------------------------------------------------------------ candidates

function refresh_cands() {
  if (st.list) relist(st.list, st.list); // a new line gets its prefix; numbers follow the lines
  st.page = 0;
  st.expanded = false;
  st.sel = 0;
  st.sel_moved = false;
  if (st.mode !== "main") return (st.cands = []);
  if (st.lang === "en") st.cands = en_rank(en_prev(), st.en_buf, en_history());
  else st.cands = zh_rank(st.text, zh_composing() ? zh_seqs() : "");
}

function shown(word) {
  return st.lang === "en" ? en_case(word) : word;
}

// Nothing being typed (start of the text, or after a word): the bar shows
// 4 suggestions and the Common Phrases key instead of "…".
function idle() {
  return st.mode === "main" && !composing();
}
function per_page() {
  return idle() || st.cands.length > SLOTS ? SLOTS - 1 : SLOTS;
}

function commit(word) {
  st.just_done = true;
  if (st.lang === "en") {
    st.text += en_case(word) + (st.after.startsWith(" ") ? "" : " ");
    if (st.caps === 1) st.caps = 0; // Title is one-shot
    st.en_buf = "";
  } else {
    // A word may cover only the first syllables typed (the others stay to
    // be converted next), or all of them (a whole converted phrase).
    const typed = [...st.zh_done, st.zh_cur].filter((c) => Object.keys(c).length);
    zh_commit(word, st.text); // learn from the pick
    st.text += word;
    const rest = typed.slice(zh_span(word, typed.length));
    st.zh_cur = rest.length && rest.at(-1) === st.zh_cur ? rest.pop() : {};
    st.zh_done = rest;
    if (zh_composing()) st.just_done = false; // still typing: the arrows browse these candidates
  }
  clear_filter_cache();
}

// Commit the top candidate if a word is being typed (before fn / punctuation).
function commit_pending() {
  const typing = st.lang === "en" ? st.en_buf : zh_composing();
  if (typing && st.cands.length) commit(st.cands[st.sel] ?? st.cands[0]);
  // Chinese: a pick that covered only the first syllables leaves the rest; convert them too.
  for (let i = 0; st.lang === "zh" && zh_composing() && i < 50; i++) {
    const c = zh_rank(st.text, zh_seqs());
    if (!c.length) break;
    commit(c[0]);
  }
  st.en_buf = "";
  st.zh_done = [];
  st.zh_cur = {};
}

function on_candidate(col) {
  const bar = mode_bar();
  if (bar) return on_key("0" + col, bar[col]); // a menu: the bar holds its own keys
  if (idle() && col === SLOTS - 1) { // Common Phrases
    st.mode = "phrases";
    st.ppage = 0;
    return;
  }
  if (st.cands.length > SLOTS && col === SLOTS - 1) { // "…": open the full list over the keys
    st.expanded = true;
    st.xpage = 0;
    return;
  }
  const i = st.page * per_page() + col;
  if (i < st.cands.length) {
    commit(st.cands[i]);
    refresh_cands();
  }
}

// Expanded list: candidates in the left 4 columns (12 per page); the right
// column is ✕ close, ▲ previous page, ▼ next page. Returns [label, action]
// for each of the 15 slots, row by row; off = the page button can't be used.
const X_COLS = 4, X_PER = 12, X_SIDE = { 4: ["✕", "close"], 9: ["▲", "prev"], 14: ["▼", "next"] };
function expanded_slots() {
  const pages = Math.max(1, Math.ceil(st.cands.length / X_PER));
  const out = [];
  let i = st.xpage * X_PER;
  for (let s = 0; s < ALL_SLOTS; s++) {
    if (X_SIDE[s]) {
      const [label, act] = X_SIDE[s];
      const off = (act === "prev" && st.xpage === 0) || (act === "next" && st.xpage >= pages - 1);
      out.push([label, act, off]);
    } else if (i < st.cands.length) out.push([shown(st.cands[i]), i++]);
    else out.push(["", null]);
  }
  return out;
}

function on_expanded(slot) {
  const [, act, off] = expanded_slots()[slot];
  if (off) return;
  if (act === "close") st.expanded = false;
  else if (act === "prev") st.sel = --st.xpage * X_PER;
  else if (act === "next") st.sel = ++st.xpage * X_PER;
  else if (typeof act === "number") {
    commit(st.cands[act]);
    refresh_cands();
  }
}

// ------------------------------------------------------------ inserting text

// Multi-tap: the same key again always cycles to its next character. Space or
// any other key confirms it (no time limit).
function multitap(id, variants, insert) {
  const t = st.tap;
  if (t && t.id === id) {
    t.i = (t.i + 1) % t.variants.length;
    st.text = t.base;
    insert(t.variants[t.i]);
    return;
  }
  st.tap = { id, base: st.text, variants, i: 0 };
  insert(variants[0]);
}

const EN_CLOSING = /^[,.…:;!?)>]/;
const EN_SPACE_AFTER = new Set([",", ".", "…", ":", ";", "!", "?"]);

function insert_punct(p) {
  if (st.lang === "en") {
    if (EN_CLOSING.test(p) && st.text.endsWith(" ")) st.text = st.text.slice(0, -1); // "word ," -> "word,"
    st.text += p + (EN_SPACE_AFTER.has(p) ? " " : "");
  } else st.text += p;
  clear_filter_cache();
}

function insert_raw(s) {
  st.text += s;
  clear_filter_cache();
}

// Title (caps 1) makes the next letter a capital, then turns itself off
// with the letter after it. Multi-tap on that same letter stays a capital.
let title_at = null;
function insert_letter(s) {
  if (st.caps === 1 && title_at !== null && title_at !== st.text.length) {
    st.caps = 0;
    title_at = null;
  }
  if (st.caps === 2) s = s.toUpperCase();
  else if (st.caps === 1) {
    s = s.toUpperCase();
    title_at = st.text.length;
  } else if (/(^|\s)$/.test(st.text) && en_title_next()) s = s.toUpperCase();
  st.text += s;
}

// Bracket key: if one is open, the close one comes first.
function pair_variants([open, close], base) {
  const depth = chars(base).reduce((d, ch) => d + (ch === open) - (ch === close), 0);
  return depth > 0 ? [close, open] : [open, close];
}

function quote_variants(base) {
  let open = "none";
  const stack = [];
  for (const ch of base) {
    if (ch === "「" || ch === "『") stack.push(ch);
    else if ((ch === "」" || ch === "』") && stack.length) stack.pop();
  }
  if (stack.length) open = stack.at(-1);
  return zh_quote_cycles[open];
}

// ------------------------------------------------------------ keys

// Read the text aloud. Chinese characters (Han, Zhuyin, full-width
// punctuation) use a Chinese voice and Latin letters an English one. Every
// other character (digits, spaces, symbols) has no language of its own: the
// number-language setting decides which voice reads it, so "我有 12 個蘋果"
// can say 十二 instead of "twelve".
const ZH_RUN = /[\p{Script=Han}\u3100-\u312f\u31a0-\u31bf\u3000-\u303f\uff00-\uffef]/u;
const EN_RUN = /[A-Za-z]/;
const LANG_OF = { zh: "zh-TW", en: "en-US" };

// Number-language settings, in the order the Fn bar cycles through them.
//   near  the closest Chinese or English character (the default)
//   ime   the language the keyboard is in now
//   zh    always Chinese        en  always English
const TTS_NUM_MODES = ["near", "ime", "zh", "en"];
const TTS_NUM_LABEL = { near: ["123 ↔", "nearest"], ime: ["123 🌐\uFE0E", "keyboard"], zh: ["123 中", "Chinese"], en: ["123 EN", "English"] };

// Language of each neutral stretch of characters. "near" works per word
// (characters between spaces), so a number is read in one voice: it goes to
// the closer side, and to the left one on a tie.
function resolve_neutral(langs, chars_, mode) {
  const fixed = mode === "zh" || mode === "en" ? LANG_OF[mode] : mode === "ime" ? LANG_OF[st.lang] : null;
  const n = langs.length;
  for (let i = 0; i < n; ) {
    if (langs[i]) { i++; continue; }
    let j = i;
    while (j < n && !langs[j]) j++; // [i, j) has no language of its own
    const left = i > 0 ? langs[i - 1] : null, right = j < n ? langs[j] : null;
    const fallback = left ?? right ?? LANG_OF[st.lang];
    for (let k = i; k < j; ) {
      if (/\s/.test(chars_[k])) { langs[k] = langs[k - 1] ?? fallback; k++; continue; } // a space goes with what is before it
      if (fixed) { langs[k++] = fixed; continue; }
      let e = k;
      while (e < j && !/\s/.test(chars_[e])) e++; // one word: [k, e)
      const dl = left ? k - i + 1 : Infinity, dr = right ? j - e + 1 : Infinity;
      const lang = dl === Infinity && dr === Infinity ? fallback : dl <= dr ? left : right;
      for (; k < e; k++) langs[k] = lang;
    }
    i = j;
  }
  return langs;
}

function speech_runs(text, mode = tts_num) {
  const cs = [...text];
  const langs = resolve_neutral(cs.map((ch) => (ZH_RUN.test(ch) ? LANG_OF.zh : EN_RUN.test(ch) ? LANG_OF.en : null)), cs, mode);
  const runs = [];
  cs.forEach((ch, i) => {
    const last = runs.at(-1);
    if (last && last.lang === langs[i]) last.text += ch;
    else runs.push({ lang: langs[i], text: ch });
  });
  return runs.filter((r) => /[\p{L}\p{N}]/u.test(r.text)); // skip runs of only spaces and symbols
}

function voice_for(lang) {
  const voices = speechSynthesis.getVoices();
  const base = lang.split("-")[0];
  return voices.find((v) => v.lang.replace("_", "-") === lang) ?? voices.find((v) => v.lang.startsWith(base));
}

// Read-aloud settings, set on the candidate bar while the Fn menu is open:
// slower / back to 1× / faster, then the number-language toggle.
// Remembered in this browser when storage is available.
const TTS_RATES = [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
let tts_rate = 1, tts_num = "near";
try {
  const r = Number(localStorage.getItem("tts_rate"));
  if (TTS_RATES.includes(r)) tts_rate = r;
  const m = localStorage.getItem("tts_num");
  if (TTS_NUM_MODES.includes(m)) tts_num = m;
} catch {}
function save(key, value) {
  try { localStorage.setItem(key, String(value)); } catch {}
}
function step_tts_rate(d) { // d = -1 slower, +1 faster, 0 back to 1×
  const i = TTS_RATES.indexOf(tts_rate);
  tts_rate = d === 0 ? 1 : TTS_RATES[Math.max(0, Math.min(TTS_RATES.length - 1, i + d))];
  save("tts_rate", tts_rate);
}
function next_tts_num() {
  tts_num = TTS_NUM_MODES[(TTS_NUM_MODES.indexOf(tts_num) + 1) % TTS_NUM_MODES.length];
  save("tts_num", tts_num);
}
// Screen layout: text box above the keys, or beside them (on the right).
let side = false;
try { side = localStorage.getItem("layout") === "side"; } catch {}
function apply_side() {
  document.querySelector(".app-container")?.classList.toggle("side", side);
}
function toggle_side() {
  side = !side;
  save("layout", side ? "side" : "above");
  apply_side();
}
apply_side();

// Date and time: the same key again cycles through the formats (multi-tap).
const pad2 = (n) => String(n).padStart(2, "0");
function date_variants(d = new Date()) {
  const y = d.getFullYear(), m = d.getMonth() + 1, day = d.getDate();
  const words = st.lang === "zh" ? `${y}年${m}月${day}日`
    : d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
  return [`${y}-${pad2(m)}-${pad2(day)}`, `${y}/${pad2(m)}/${pad2(day)}`, words];
}
function time_variants(d = new Date()) {
  const h = d.getHours(), min = pad2(d.getMinutes()), h12 = h % 12 || 12;
  const twelve = st.lang === "zh" ? `${h < 12 ? "上午" : "下午"}${h12}:${min}` : `${h12}:${min} ${h < 12 ? "AM" : "PM"}`;
  return [`${pad2(h)}:${min}`, twelve];
}
// ------------------------------------------------------------ menu functions

// Undo / redo: snapshots of the whole text and the cursor, taken around every
// key press that changes the text (track() below).
const undo_stack = [], redo_stack = [], UNDO_MAX = 200;
const snapshot = () => ({ full: st.text + st.after, pos: st.text.length });
function restore({ full, pos }) {
  st.en_buf = "";
  st.zh_done = [];
  st.zh_cur = {};
  st.tap = null;
  st.selection = null;
  st.text = full.slice(0, pos);
  st.after = full.slice(pos);
  clear_filter_cache();
}
let undoing = false; // set by undo / redo, so track() doesn't record them
function track(fn) {
  const before = snapshot();
  undoing = false;
  fn();
  if (undoing || snapshot().full === before.full) return;
  undo_stack.push(before);
  if (undo_stack.length > UNDO_MAX) undo_stack.shift();
  redo_stack.length = 0;
}
function undo_redo(from, to) {
  if (!from.length) return;
  undoing = true;
  to.push(snapshot());
  restore(from.pop());
}

// Save / Load: one slot in the browser's storage; saving overwrites it.
const SAVE_KEY = "saved_text";
const saved_text = () => { try { return localStorage.getItem(SAVE_KEY); } catch { return null; } };
let saved_at = null;

// The text the Opt and Export functions work on: the selection, if there is
// one, else all of it. Export leaves out the list prefixes.
function target() {
  const full = st.text + st.after;
  return st.selection ? full.slice(...st.selection) : full;
}
const out_text = () => list_free(target()).replace(/[ \t]+/g, " ").trim();
function replace_range(a, b, s) {
  const full = st.text + st.after;
  const next = full.slice(0, a) + s + full.slice(b);
  st.text = next.slice(0, a + s.length);
  st.after = next.slice(a + s.length);
  st.selection = null;
  clear_filter_cache();
}
function set_all(text) {
  replace_range(0, (st.text + st.after).length, text);
}

// Line editing: fn gets the lines (without list prefixes) and the cursor
// [line, column], and returns them changed. List prefixes are put back after.
function edit_lines(fn) {
  const full = st.text + st.after;
  const lines = full.split("\n");
  let line = st.text.split("\n").length - 1, col = st.text.length - (st.text.lastIndexOf("\n") + 1);
  const heads = lines.map((l) => (st.list ? l.match(LIST_HEAD[st.list])?.[0] ?? "" : ""));
  const bodies = lines.map((l, i) => l.slice(heads[i].length));
  col = Math.max(0, col - heads[line].length);
  const [out, l2, c2] = fn(bodies, line, col);
  const at = Math.max(0, Math.min(out.length - 1, l2));
  const pos = out.slice(0, at).reduce((n, l) => n + l.length + 1, 0) + Math.max(0, Math.min(out[at].length, c2));
  const text = out.join("\n");
  st.text = text.slice(0, pos);
  st.after = text.slice(pos);
  st.selection = null;
  st.just_done = false;
  if (st.list) relist(null, st.list);
  clear_filter_cache();
}
// One step left or right without splitting an emoji or other 2-unit character.
const step_left = (s, c) => c - (c >= 2 && /[\udc00-\udfff]/.test(s[c - 1]) ? 2 : 1);
const step_right = (s, c) => c + (/[\ud800-\udbff]/.test(s[c]) ? 2 : 1);

function open_url(url) {
  globalThis.open?.(url, "_blank", "noopener");
}
const q = (s) => encodeURIComponent(s);
// Translate: mostly Chinese -> English, else English -> Chinese.
function zh_heavy(s) {
  const han = (s.match(/\p{Script=Han}/gu) ?? []).length, latin = (s.match(/[A-Za-z]/g) ?? []).length;
  return han >= latin;
}
function stamp(d = new Date()) {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`;
}
function save_txt() {
  const url = URL.createObjectURL(new Blob([st.text + st.after], { type: "text/plain;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: `10k-ime-${stamp()}.txt` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
// Open .txt: the file replaces the text (⟲ undo brings the old text back).
const file_input = Object.assign(document.createElement("input"), { type: "file", accept: ".txt,text/plain" });
file_input.addEventListener("change", async () => {
  const f = file_input.files?.[0];
  file_input.value = "";
  if (!f) return;
  const text = (await f.text()).replace(/\r\n?/g, "\n");
  track(() => set_all(text));
  refresh_cands();
  draw();
});
async function paste() {
  let s;
  try { s = await navigator.clipboard.readText(); } catch { return; } // the browser said no
  if (!s) return;
  s = s.replace(/\r\n?/g, "\n");
  track(() => {
    const [a, b] = st.selection ?? [st.text.length, st.text.length];
    replace_range(a, b, s);
  });
  refresh_cands();
  draw();
}
const copy_text = (s) => navigator.clipboard?.writeText(s).catch(() => {});

// Each menu function: run(), and optional live parts: off() greys it out,
// on() rings it, label() / sub() change what it shows, kind its color
// ("action" if not set). keep: the selection stays for it.
const has_text = () => (st.text + st.after).length > 0;
const no_out = () => !out_text();
const time_hm = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const ACTIONS = {
  // Fn bar
  undo: { run: () => undo_redo(undo_stack, redo_stack), off: () => !undo_stack.length, kind: "edit" },
  redo: { run: () => undo_redo(redo_stack, undo_stack), off: () => !redo_stack.length, kind: "edit" },
  save: {
    run: () => { save(SAVE_KEY, st.text + st.after); saved_at = new Date(); },
    sub: () => (saved_at ? "saved " + time_hm(saved_at) : "save"),
  },
  load: { run: () => set_all(saved_text() ?? ""), off: () => saved_text() === null, kind: "edit" },
  layout: { run: toggle_side, label: () => (side ? "◨" : "⬒"), sub: () => (side ? "text: side" : "text: top") },
  // Opt bar
  cut: {
    keep: true, kind: "edit", off: () => !has_text(),
    run() {
      copy_text(target());
      const [a, b] = st.selection ?? [0, (st.text + st.after).length];
      replace_range(a, b, "");
    },
  },
  copy: { keep: true, off: () => !has_text(), run: () => copy_text(target()) },
  paste: { keep: true, kind: "edit", run: paste },
  // Opt keys: the cursor
  up: { run: () => edit_lines((L, l, c) => [L, l - 1, l === 0 ? 0 : c]) },
  down: { run: () => edit_lines((L, l, c) => [L, l + 1, l === L.length - 1 ? L[l].length : c]) },
  left: { run: () => edit_lines((L, l, c) => (c > 0 ? [L, l, step_left(L[l], c)] : [L, l - 1, l ? L[l - 1].length : 0])) },
  right: { run: () => edit_lines((L, l, c) => (c < L[l].length ? [L, l, step_right(L[l], c)] : l < L.length - 1 ? [L, l + 1, 0] : [L, l, c])) },
  home: { run: () => edit_lines((L, l) => [L, l, 0]) },
  end: { run: () => edit_lines((L, l) => [L, l, L[l].length]) },
  // Opt keys: lines
  trim: {
    kind: "edit", // spaces at the ends of each line, and runs of spaces inside
    run: () => edit_lines((L, l, c) => {
      const before = L[l].slice(0, c).replace(/^[ \t　]+/, "").replace(/[ \t　]+/g, " ");
      return [L.map((x) => x.replace(/[ \t　]+/g, " ").trim()), l, before.length];
    }),
  },
  dup_line: { kind: "edit", run: () => edit_lines((L, l, c) => [[...L.slice(0, l + 1), L[l], ...L.slice(l + 1)], l + 1, c]) },
  del_line: {
    kind: "edit",
    run: () => edit_lines((L, l) => (L.length === 1 ? [[""], 0, 0] : [L.filter((_, i) => i !== l), Math.min(l, L.length - 2), 0])),
  },
  dedupe: { // keeps the first of each repeated line; empty lines stay
    kind: "edit",
    run: () => edit_lines((L, l, c) => {
      const seen = new Set(), out = [];
      let at = 0;
      L.forEach((x, i) => {
        const key = x.trim();
        if (key && seen.has(key)) return;
        seen.add(key);
        if (i <= l) at = out.length;
        out.push(x);
      });
      return [out, at, at === out.length - 1 || out[at] === L[l] ? c : 0];
    }),
  },
  // Export bar: new tabs
  search: { keep: true, off: no_out, run: () => open_url("https://www.google.com/search?q=" + q(out_text())) },
  translate: {
    keep: true, off: no_out,
    sub: () => (has_text() ? (zh_heavy(out_text()) ? "中 → EN" : "EN → 中") : "translate"),
    run() {
      const t = out_text(), [sl, tl] = zh_heavy(t) ? ["zh-TW", "en"] : ["en", "zh-TW"];
      open_url(`https://translate.google.com/?sl=${sl}&tl=${tl}&text=${q(t)}&op=translate`);
    },
  },
  maps: { keep: true, off: no_out, run: () => open_url("https://www.google.com/maps/search/?api=1&query=" + q(out_text())) },
  youtube: { keep: true, off: no_out, run: () => open_url("https://www.youtube.com/results?search_query=" + q(out_text())) },
  // Export keys: share and files
  share: { keep: true, off: () => no_out() || !navigator.share, run: () => navigator.share({ text: out_text() }).catch(() => {}) },
  email: { keep: true, off: no_out, run: () => (location.href = "mailto:?body=" + q(list_free(target()).trim())) },
  line: { keep: true, off: no_out, run: () => open_url("https://line.me/R/share?text=" + q(list_free(target()).trim())) },
  save_txt: { off: () => !has_text(), run: save_txt },
  load_txt: { kind: "edit", run: () => file_input.click() },
  // Export keys: read aloud
  tts_slower: { off: () => tts_rate === TTS_RATES[0], run: () => step_tts_rate(-1) },
  tts_speed: {
    run: () => step_tts_rate(0), on: () => tts_rate !== 1,
    label: () => tts_rate + "×", sub: () => (tts_rate === 1 ? "speed" : "↺ 1×"),
  },
  tts_faster: { off: () => tts_rate === TTS_RATES.at(-1), run: () => step_tts_rate(1) },
  tts_num: { run: next_tts_num, label: () => TTS_NUM_LABEL[tts_num][0], sub: () => TTS_NUM_LABEL[tts_num][1] },
};

// ------------------------------------------------------------ common phrases

// Saved in the browser, one list per language; the defaults until changed.
// File format (Import / Export .json): {"zh": [...], "en": [...]}.
const DEFAULT_PHRASES = {
  zh: ["你好", "謝謝！", "不客氣", "不好意思", "好的，沒問題", "請稍等一下", "收到，謝謝", "再見！",
    "我快到了", "我已經到了", "現在方便嗎？", "我在忙，晚點回", "請問在哪裡？", "麻煩你了", "路上小心", "晚一點聯絡"],
  en: ["Hello!", "Thank you!", "You're welcome.", "Excuse me.", "Sounds good!", "Just a moment.", "Got it, thanks!",
    "See you soon!", "On my way!", "I'm here.", "Are you free now?", "Busy, talk later.", "Where are you?",
    "Can you help me?", "Take care!", "Let me know."],
};
const PHRASE_KEY = "phrases", PHRASES_PER = 8;
let phrases = structuredClone(DEFAULT_PHRASES);
try {
  const p = JSON.parse(localStorage.getItem(PHRASE_KEY));
  if (p && Array.isArray(p.zh) && Array.isArray(p.en)) phrases = p;
} catch {}
const save_phrases = () => save(PHRASE_KEY, JSON.stringify(phrases));
const my_phrases = () => phrases[st.lang];
const phrase_pages = () => Math.max(1, Math.ceil(my_phrases().length / PHRASES_PER));

// Adds phrases not already in the list; returns how many were new.
function add_phrases(lang, list) {
  let n = 0;
  for (const raw of list) {
    const p = typeof raw === "string" ? raw.trim() : "";
    if (p && !phrases[lang].includes(p)) {
      phrases[lang].push(p);
      n++;
    }
  }
  if (n) save_phrases();
  return n;
}

// A long phrase goes on two lines (at the space nearest the middle, or the
// middle character in Chinese), so it isn't squeezed into tiny text.
function phrase_label(p) {
  const c = chars(p);
  if (c.length <= (/[A-Za-z]/.test(p) ? 10 : 5)) return p;
  const mid = p.length / 2, spaces = [...p.matchAll(/ /g)].map((m) => m.index);
  if (spaces.length) {
    const at = spaces.reduce((a, b) => (Math.abs(b - mid) < Math.abs(a - mid) ? b : a));
    return p.slice(0, at) + "\n" + p.slice(at + 1);
  }
  const half = Math.ceil(c.length / 2);
  return c.slice(0, half).join("") + "\n" + c.slice(half).join("");
}

// Typing a phrase: English gets a space before (after a word) and after it.
function insert_phrase(p) {
  if (st.lang === "en") {
    if (st.text && !/\s$/.test(st.text)) st.text += " ";
    st.text += p + (st.after.startsWith(" ") ? "" : " ");
  } else st.text += p;
  st.just_done = false;
  clear_filter_cache();
}

// 8 phrases (4 a row) and ▲ ▼ for the pages, on the right.
function phrase_layout() {
  const list = my_phrases(), start = st.ppage * PHRASES_PER, last = phrase_pages() - 1;
  const kind = st.edit_pick ? "tone" : "input"; // picking one to edit: the phrases change color
  const key = (i) => (start + i < list.length ? { ...K(phrase_label(list[start + i]), "phrase", list[start + i]), kind } : K("", "none"));
  return [
    [0, 1, 2, 3].map(key).concat({ ...K("▲", "ppage", -1, st.ppage === 0), kind: "menu" }),
    [4, 5, 6, 7].map(key).concat({ ...K("▼", "ppage", 1, st.ppage >= last), kind: "menu" }),
  ];
}

const json_input = Object.assign(document.createElement("input"), { type: "file", accept: ".json,application/json" });
json_input.addEventListener("change", async () => {
  const f = json_input.files?.[0];
  json_input.value = "";
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    if (Array.isArray(data)) add_phrases(st.lang, data); // a plain list: this language
    else for (const lang of ["zh", "en"]) if (Array.isArray(data?.[lang])) add_phrases(lang, data[lang]);
  } catch {} // not JSON: nothing changes
  draw();
});
function export_phrases() {
  const url = URL.createObjectURL(new Blob([JSON.stringify(phrases, null, 2)], { type: "application/json" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: "10k-ime-phrases.json" });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
let stored_flash = ""; // "stored ✓" on the Store key until the next key press
Object.assign(ACTIONS, {
  store: {
    off: () => !list_free(st.text + st.after).trim(),
    sub: () => stored_flash || "store",
    run() {
      const n = add_phrases(st.lang, [list_free(st.text + st.after)]);
      st.ppage = phrase_pages() - 1; // show where it went
      stored_flash = n ? "stored ✓" : "already in";
    },
  },
  import_phrases: { run: () => json_input.click() },
  export_phrases: { run: export_phrases },
});

// ------------------------------------------------------------ input mode

// Replace and Edit phrase ask for text typed with this keyboard. The text in
// the box is stashed, the box is emptied for the answer, and a prompt shows
// on top. In the Fn menu ↵ becomes ✓ (submit) and ⌧ becomes ✗ (cancel).
// Either way the stashed text comes back (changed, after a Replace).
const INPUT_KEYS = {
  newline: { ...K("✓", "submit"), sub: "submit" },
  clear: { ...K("✗", "cancel"), sub: "cancel" },
};
function start_input(kind, prompt, prefill = "", data = {}) {
  commit_pending();
  st.input = {
    kind, prompt, ...data,
    stash: { ...snapshot(), list: st.list, mode: st.mode },
    undo: [undo_stack.splice(0), redo_stack.splice(0)], // undo works inside the answer only
  };
  st.list = null;
  st.selection = null;
  st.tap = null;
  st.text = prefill;
  st.after = "";
  st.mode = "main";
  undoing = true; // the switch itself is not an undo step
  clear_filter_cache();
}
// Back to the stashed text; returns what was typed, or null when cancelled.
function end_input(submitted = false) {
  const inp = st.input, answer = st.text + st.after;
  if (!inp) return null;
  restore(inp.stash);
  undo_stack.splice(0, undo_stack.length, ...inp.undo[0]);
  redo_stack.splice(0, redo_stack.length, ...inp.undo[1]);
  st.list = inp.stash.list;
  st.mode = inp.stash.mode === "phrases" ? "phrases" : "main";
  st.ppage = Math.min(st.ppage, phrase_pages() - 1); // 🌐 inside the answer: the other list may be shorter
  st.input = null;
  undoing = true;
  return submitted ? answer : null;
}
function submit_input() {
  const inp = st.input;
  if (inp.kind === "find") { // step 1 of 2: next, what to put in its place
    const find = (st.text + st.after).replace(/ $/, ""); // the space a typed word ends with
    if (!find) return end_input();
    inp.kind = "replace";
    inp.prompt = st.lang === "en" ? `Replace “${find}” with` : `把「${find}」換成`;
    inp.find = find;
    st.mode = "main";
    st.text = "";
    st.after = "";
    clear_filter_cache();
    undo_stack.length = redo_stack.length = 0;
    undoing = true;
    return;
  }
  const answer = end_input(true);
  if (inp.kind === "replace") replace_all(inp.find, answer.replace(/ $/, ""));
  else if (inp.kind === "edit_phrase") {
    const list = phrases[inp.lang], i = list.indexOf(inp.phrase), text = answer.trim();
    if (i >= 0) text ? list.splice(i, 1, text) : list.splice(i, 1); // empty: delete the phrase
    st.ppage = Math.min(st.ppage, phrase_pages() - 1);
    save_phrases();
  }
}
// Every match in the text (plain text, case-sensitive). The cursor stays
// with the text around it. One undo step brings the old text back.
function replace_all(find, rep) {
  const full = st.text + st.after;
  if (!full.includes(find)) return;
  undo_stack.push(snapshot());
  redo_stack.length = 0;
  const before = st.text.split(find).join(rep), next = full.split(find).join(rep);
  st.text = next.slice(0, before.length);
  st.after = next.slice(before.length);
  clear_filter_cache();
}
function edit_phrase(p) {
  start_input("edit_phrase", st.lang === "en" ? "Edit phrase (empty: delete)" : "編輯常用語（清空即刪除）", p,
    { lang: st.lang, phrase: p });
  st.input.stash.mode = "phrases"; // come back to the list
}
Object.assign(ACTIONS, {
  replace: {
    off: () => !!st.input || !has_text(),
    run: () => start_input("find", st.lang === "en" ? "Find" : "尋找", st.selection ? target() : ""),
  },
  edit_phrases: {
    off: () => !!st.input || !my_phrases().length,
    on: () => st.edit_pick,
    sub: () => (st.edit_pick ? (st.lang === "en" ? "tap a phrase" : "點選一句") : "edit"),
    run: () => (st.edit_pick = !st.edit_pick),
  },
});

// A "do" key with its live label, sub line and state filled in.
function resolve(key) {
  if (key.act !== "do") return key;
  const a = ACTIONS[key.val];
  return {
    ...key, label: a.label?.() ?? key.label, sub: a.sub?.() ?? key.sub,
    off: a.off?.() ?? false, on: a.on?.() ?? false, kind: a.kind ?? "action",
  };
}

// What the bar above the keys holds outside of typing, by mode: 5 keys, or
// null for the usual candidates. A key's kind (optional) sets its color.
const NONE = K("", "none");
function mode_bar() {
  switch (st.mode) {
    case "fn": case "opt": case "export": case "phrases":
      return menu_bars[st.mode].map(resolve);
    case "number": { // date and time: the same key again cycles through the formats (multi-tap)
      const d = new Date(), dates = date_variants(d), times = time_variants(d);
      return [
        { ...K(dates[0].slice(5).replace("-", "/"), "raw", dates), sub: "date", kind: "punc" },
        { ...K(times[0], "raw", times), sub: "time", kind: "punc" },
        NONE, NONE, NONE,
      ];
    }
    case "punc":
      return [
        { ...K("•", "list", "bullet"), sub: "bullets", on: st.list === "bullet", kind: "action" },
        { ...K("1.", "list", "number"), sub: "numbers", on: st.list === "number", kind: "action" },
        NONE, NONE, NONE,
      ];
  }
  return null;
}

function speak() {
  if (!("speechSynthesis" in globalThis)) return;
  speechSynthesis.cancel(); // pressing again restarts instead of queueing twice
  for (const { lang, text } of speech_runs(st.text + st.after)) {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    u.rate = tts_rate;
    const v = voice_for(lang);
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  }
}
globalThis.speechSynthesis?.getVoices(); // the voice list loads lazily in some browsers

function on_key(id, key) {
  if (key.off) return;
  if (!(key.act === "do" && key.val === "store")) stored_flash = "";
  // A selection stays while going through the menus, for the functions that use it.
  if (!["fn", "mode", "exit"].includes(key.act) && !(key.act === "do" && ACTIONS[key.val].keep)) st.selection = null;
  st.just_done = false; // any key ends browsing the suggestions (committing sets it again)
  const tapping = st.tap; // a multi-tap character waiting to be confirmed
  if (!["tap", "raw", "letter", "pair", "quote"].includes(key.act)) st.tap = null;
  const c = st.zh_cur;
  switch (key.act) {
    // ---- English main
    case "key":
      st.en_buf += key.val;
      break;
    // ---- shared main
    case "space":
      if (st.mode === "main" && st.lang === "en" && st.en_buf) {
        if (st.cands.length) commit(st.cands[st.sel] ?? st.cands[0]); // keys that match no word stay for backspace
      } else if (st.mode === "main" && st.lang === "zh" && zh_composing()) {
        if (st.cands.length) commit(st.cands[st.sel] ?? st.cands[0]);
      } else if (st.mode === "main" && st.sel_moved && st.cands[st.sel]) {
        commit(st.cands[st.sel]); // a suggestion picked with the arrows
      } else if (!tapping) insert_raw(" "); // with a multi-tap character waiting, Space only confirms it
      break;
    case "bs":
      if (!composing() && !tapping && list_back()) break;
      if (st.mode === "main" && st.lang === "en" && st.en_buf) st.en_buf = st.en_buf.slice(0, -1);
      else if (st.mode === "main" && st.lang === "zh" && zh_composing()) zh_back();
      else if (st.mode === "main") delete_back();
      else if (tapping) { // multi-tap modes: one character at a time; a waiting one goes first
        st.text = tapping.base;
        clear_filter_cache();
      } else delete_last_char();
      break;
    case "fn":
      commit_pending();
      st.mode = "fn";
      break;
    case "punc": // Chinese main row: straight to punctuation
      commit_pending();
      st.mode = "punc";
      break;
    // ---- Chinese main
    case "zh_group":
      c.group = key.val; // pressing another group switches without backspace
      delete c.initial;
      delete c.ini_label;
      break;
    case "zh_initial":
      [c.initial, c.ini_label] = key.val;
      break;
    case "zh_vowel":
      c.vowel = key.val;
      break;
    case "zh_coda":
      c.coda = key.val;
      break;
    case "zh_tone":
      c.tone = key.val;
      st.zh_done.push(c);
      st.zh_cur = {};
      break;
    case "zh_wild": // end the syllable at its consonant; next comes another consonant
      c.wild = true;
      st.zh_done.push(c);
      st.zh_cur = {};
      break;
    // ---- fn menu
    case "exit":
      st.edit_pick = false;
      st.mode = "main";
      break;
    case "mode":
      st.mode = key.val;
      break;
    case "newline":
      insert_raw("\n");
      st.mode = "main";
      break;
    case "lang":
      st.lang = st.lang === "en" ? "zh" : "en";
      st.mode = "main";
      break;
    case "clear":
      st.text = "";
      st.after = "";
      clear_filter_cache();
      st.mode = "main";
      break;
    case "do": // a menu function; the menu stays open
      ACTIONS[key.val].run();
      break;
    case "list":
      toggle_list(key.val);
      break;
    case "phrase":
      if (st.edit_pick) { // ✎ then a phrase: edit it
        st.edit_pick = false;
        edit_phrase(key.val);
        break;
      }
      insert_phrase(key.val); // types it and goes back to the keys
      st.mode = "main";
      break;
    case "submit":
      commit_pending();
      submit_input();
      break;
    case "cancel":
      end_input();
      break;
    case "ppage":
      st.ppage += key.val;
      break;
    case "tts": // stays in the menu, like caps
      speak();
      break;
    case "caps": // stays in the menu so it can be pressed again
      st.caps = (st.caps + 1) % 3;
      title_at = null;
      break;
    // ---- multi-tap modes ("classic")
    case "tap":
      multitap(id, key.val, insert_punct);
      break;
    case "raw":
      multitap(id, key.val, insert_raw);
      break;
    case "letter":
      multitap(id, key.val, insert_letter);
      break;
    case "pair":
      multitap(id, st.tap?.id === id ? st.tap.variants : pair_variants(key.val, st.text), insert_punct);
      break;
    case "quote":
      multitap(id, st.tap?.id === id ? st.tap.variants : quote_variants(st.text), insert_punct);
      break;
  }
  if (key.act !== "none") refresh_cands();
}

// ------------------------------------------------------------ drawing

// Key color groups (style.css colors buttons by data-kind).
const KIND = {
  key: "group", // English letter-group keys reuse the Zhuyin consonant-group color
  letter: "input", raw: "input", zh_initial: "input",
  zh_group: "group", zh_vowel: "vowel", zh_coda: "coda", zh_tone: "tone", zh_wild: "tone",
  tap: "punc", pair: "punc", quote: "punc", space: "space",
  // Function keys, by what they do:
  //   menu    opens another set of keys (Fn, 123, ?!, abc…, "…" in the bar)
  //   edit    changes the text right away (⌫, ↵, ⌧)
  //   action  leaves the text alone: ⇧, ⧉, 🔊, 🌐, ✕ (closes the candidate list)
  //   fn      Fn and ✕, which share the top-left corner: their own color
  fn: "fn", exit: "fn", mode: "menu", punc: "menu",
  bs: "edit", newline: "edit", clear: "edit",
  lang: "action", caps: "action", tts: "action", do: "action", list: "action", none: "none",
  phrase: "input", ppage: "menu", submit: "tone", cancel: "edit",
};

// Label sizes. All keys share one size (and the candidates another), so "T"
// is not huge next to "LMN": the size that fits the middle label. Labels
// longer than that shrink on their own instead of shrinking every key.
const measure = document.createElement?.("canvas")?.getContext?.("2d");
// Largest label: a share of the button height and of its width, so a
// one-glyph key ("Fn", "ㄅ") isn't far bigger than a word ("Space").
const KEY_MAX = [0.4, 0.46], CAND_MAX = [0.46, 0.62], ROOM_W = 0.86;
// Zhuyin and tone marks are drawn small inside their em box; scale them up
// so they look as big as the Latin and Han labels next to them.
// Full-width punctuation (，。「」) is small for the same reason.
const ZHUYIN = /^[\u3100-\u312f\u31a0-\u31bf/\s]+$/u, TONES = /^[ˇˋˊ˙ˉ]+$/u;
const CJK_PUNCT = /^[\u3000-\u303f\uff00-\uff65…—\s]+$/u;
// Some key symbols are small glyphs too.
const SYMBOL_SCALE = { [SYM.space]: 1.8, [SYM.tts]: 1.3, [SYM.lang]: 1.2, [SYM.copy]: 1.15, [SYM.newline]: 1.15 };
const glyph_scale = (t) =>
  SYMBOL_SCALE[t] ?? (TONES.test(t) ? 2.4 : ZHUYIN.test(t) || CJK_PUNCT.test(t) ? 1.3 : 1);

// h: the height to size against (the shortest button of the group, so a
// shorter row doesn't end up with smaller labels than the rows below it).
// A label is the main text plus, for some Chinese keys, a smaller second line
// with the other sounds the key leads to. The main text is sized like any
// other key; the second line is half its size, smaller if it is too wide.
const SUB_EM = 0.5; // size of the second line, relative to the main text

function set_label(el, label, sub = "") {
  el.textContent = label;
  if (sub) {
    el.append(document.createElement("br")); // own line even if the stylesheet is stale
    const s = document.createElement("span");
    s.className = "sub";
    s.textContent = sub;
    el.append(s);
    el.dataset.sub = sub;
  } else delete el.dataset.sub;
}

const main_text = (el) => (el.dataset.sub ? el.firstChild.textContent : el.innerText);

function fit_size(el, [h_share, w_share], h = el.clientHeight) {
  const text = main_text(el);
  if (!measure || !text || !el.clientWidth) return [Infinity, Infinity];
  const cs = getComputedStyle(el);
  measure.font = `${cs.fontWeight} 100px ${cs.fontFamily}`;
  const lines = text.split("\n");
  const w = Math.max(...lines.map((l) => measure.measureText(l).width)) / 100; // width per 1px of font size
  const rows = lines.length + (el.dataset.sub ? SUB_EM : 0); // room for one small line; more if it fits
  const fits = (el.clientWidth * ROOM_W) / Math.max(w, 0.01); // widest size that fits
  const high = (h * 0.8) / (rows * 1.15); // two lines must fit too
  return [Math.min(h * h_share, el.clientWidth * w_share, fits, high), Math.min(fits, high)];
}

// Second line: SUB_EM of the main size, or smaller to fit the key's width.
// If that comes out much smaller, the list is split over more lines (at the
// dots), as many as fit under the main text.
function fit_sub(el, main_px, row_px = main_px) {
  const sub = el.querySelector(".sub");
  if (!sub || !measure) return;
  measure.font = `400 100px ${getComputedStyle(el).fontFamily}`;
  const room_w = el.clientWidth * ROOM_W, want = row_px * SUB_EM;
  const room_h = el.clientHeight * 0.85 - main_px * 1.15;
  const parts = el.dataset.sub.split("·");
  const split = (n) => {
    const per = Math.ceil(parts.length / n), out = [];
    for (let i = 0; i < parts.length; i += per) out.push(parts.slice(i, i + per).join("·"));
    return out;
  };
  const size_for = (lines) => Math.min(want, room_h / (lines.length * 1.2),
    room_w / Math.max(...lines.map((l) => measure.measureText(l).width / 100), 0.01));
  let best = split(1), best_size = size_for(best);
  if (best_size < want * 0.6)
    for (let n = 2; n <= parts.length; n++) {
      const lines = split(n), size = size_for(lines);
      if (size > best_size * 1.1) [best, best_size] = [lines, size];
    }
  sub.textContent = best.join("\n");
  sub.style.fontSize = Math.max(9, best_size) + "px";
  // The estimate above can miss (fonts, padding): shrink until it really fits.
  const box = el.getBoundingClientRect(), pad = el.clientHeight * 0.06;
  for (let i = 0; i < 12 && sub.getBoundingClientRect().bottom > box.bottom - pad; i++) {
    const now = parseFloat(sub.style.fontSize);
    if (now > 8) sub.style.fontSize = now * 0.9 + "px";
    else el.style.fontSize = parseFloat(el.style.fontSize) * 0.9 + "px"; // last resort: smaller main text
  }
}

// A long Zhuyin label ("ㄚㄞㄠㄢㄤ") on one line gets tiny; put it on two.
function maybe_wrap(el, max) {
  if (el.dataset.sub) return;
  const g = chars(el.innerText);
  if (g.length < 4 || /[\sA-Za-z0-9]/.test(el.innerText) || TONES.test(el.innerText)) return;
  const half = Math.ceil(g.length / 2);
  const [, one] = fit_size(el, max);
  const keep = el.innerText;
  el.innerText = g.slice(0, half).join("") + "\n" + g.slice(half).join("");
  const [, two] = fit_size(el, max);
  if (two < one * 1.2) el.innerText = keep;
}

function fit_group(els, max, wrap = false) {
  if (wrap) els.forEach((el) => maybe_wrap(el, max));
  const h = Math.min(...els.map((el) => el.clientHeight));
  const sizes = els.map((el) => fit_size(el, max, h));
  const finite = sizes.map(([cap]) => cap).filter(Number.isFinite).sort((x, y) => x - y);
  if (!finite.length) return;
  const shared = finite[Math.floor((finite.length - 1) / 2)];
  els.forEach((el, i) => {
    const multi = el.innerText.includes("\n") || !!el.dataset.sub;
    const k = Math.min(glyph_scale(main_text(el)), multi ? 1.3 : Infinity), [cap, fits] = sizes[i];
    const size = Math.max(11, Math.min(shared, cap) * k <= fits ? Math.min(shared, cap) * k : fits);
    el.style.fontSize = size + "px";
    fit_sub(el, size, shared * k); // second line follows the row's size, not a squeezed label
  });
}

function fit_all() {
  const row = (r) => [0, 1, 2, 3, 4].map((c) => $("" + r + c));
  if (st.expanded) fit_group([...row(0), ...row(1), ...row(2)], CAND_MAX);
  else {
    fit_group(row(0), CAND_MAX);
    fit_group([...row(1), ...row(2)], KEY_MAX, true);
  }
}

function draw_buttons() {
  if (st.expanded) {
    expanded_slots().forEach(([label, act, off], s) => {
      const el = $("" + Math.floor(s / 5) + (s % 5));
      set_label(el, label);
      el.disabled = !!off;
      el.classList.remove("on");
      el.classList.toggle("off", !!off);
      el.classList.toggle("first", act === st.sel);
      el.dataset.kind = typeof act === "number" ? "cand" : act === null ? "empty" : act === "close" ? "action" : "menu";
    });
    return fit_all();
  }
  const lay = layout();
  for (let i = 0; i < 2; i++)
    for (let j = 0; j < 5; j++) {
      const el = $("" + (i + 1) + j), key = lay[i][j];
      set_label(el, key.label, key.sub);
      el.disabled = !!key.off;
      el.classList.toggle("off", !!key.off);
      el.classList.toggle("on", !!key.on);
      el.classList.remove("first"); // left over from the expanded list
      el.dataset.kind = key.kind ?? KIND[key.act] ?? "input";
    }

  const bar = mode_bar();
  if (bar) { // no suggestions in the menus: the bar holds their own buttons
    bar.forEach((key, i) => {
      const el = $("0" + i);
      set_label(el, key.label, key.sub);
      el.disabled = !!key.off;
      el.dataset.kind = key.label ? key.kind ?? KIND[key.act] ?? "action" : "empty";
      el.classList.toggle("off", !!key.off);
      el.classList.toggle("first", false);
      el.classList.toggle("on", !!key.on);
    });
    return fit_all();
  }
  const per = per_page(), start = st.page * per;
  for (let i = 0; i < SLOTS; i++) {
    const el = $("0" + i);
    set_label(el, "");
    el.classList.remove("on", "off"); // left over from a menu bar
    el.disabled = false; // a greyed-out menu key (redo, load ...) left this slot disabled
    el.dataset.kind = "cand";
    if (idle() && i === SLOTS - 1) {
      set_label(el, "❝❞", "phrases");
      el.dataset.kind = "menu";
    } else if (st.cands.length > SLOTS && i === SLOTS - 1) {
      el.innerText = "…";
      el.dataset.kind = "menu";
    } else el.innerText = start + i < st.cands.length ? shown(st.cands[start + i]) : "";
    if (el.innerText === "") el.dataset.kind = "empty";
    el.classList.toggle("first", el.dataset.kind === "cand" && start + i === st.sel);
  }
  fit_all();
}

// ------------------------------------------------------------ text box and cursor

// The textarea takes taps (to move the cursor) but its own text and caret are
// hidden; a copy laid out the same way is drawn under it. That copy shows the
// word being typed underlined and a cursor that does not blink.
const box = $("buffer");
const is_textarea = box?.tagName === "TEXTAREA" || box?.tagName === "INPUT";
let view = null, mark = null, count = null, prompt = null, sync_btn = null;
if (is_textarea) {
  box.readOnly = false; // Chrome hides the caret in a readonly box; beforeinput below blocks typing instead
  box.setAttribute("inputmode", "none"); // no phone keyboard: this IME is the keyboard
  box.addEventListener("beforeinput", (e) => e.preventDefault()); // no typing into it directly
  box.classList.add("buffer-input");
  view = document.createElement("div");
  view.className = "buffer-view";
  view.setAttribute("aria-hidden", "true");
  box.before(view);
  box.addEventListener("scroll", () => (view.scrollTop = box.scrollTop));
  const bar = document.createElement("div");
  bar.className = "status-bar";
  prompt = document.createElement("div");
  prompt.className = "status-mark prompt-mark";
  count = document.createElement("div");
  count.className = "status-mark count-mark";
  mark = document.createElement("div");
  mark.className = "status-mark";
  sync_btn = document.createElement("button");
  sync_btn.type = "button";
  sync_btn.className = "status-mark sync-mark";
  sync_btn.dataset.sync = "off";
  sync_btn.textContent = "⇄ 同步";
  sync_btn.addEventListener("pointerdown", (e) => e.stopPropagation());
  sync_btn.addEventListener("click", () => open_sync_modal());
  bar.append(prompt, count, mark, sync_btn);
  box.after(bar);
}

// Characters (not line breaks) and words of the text, without list
// prefixes or the word being typed. Each Chinese character is a word.
const WORDS = /\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}\p{N}])+(?:['’\-](?:(?!\p{Script=Han})[\p{L}\p{N}])+)*/gu;
function counts() {
  const t = list_free(st.text + st.after);
  return [chars(t.replace(/\n/g, "")).length, t.match(WORDS)?.length ?? 0];
}
const plural = (n, one) => n + " " + one + (n === 1 ? "" : "s");

function pending_text() {
  if (st.lang === "en" && st.en_buf) {
    const w = st.cands[st.sel] ?? st.cands[0];
    return w ? en_case(w) : st.en_buf;
  }
  if (st.lang === "zh" && zh_composing())
    return [...st.zh_done, st.zh_cur].map(zh_syllable_label).filter((s) => s).join(" ") || "…";
  return "";
}

function span(cls, text) {
  const el = document.createElement("span");
  el.className = cls;
  el.textContent = text;
  return el;
}

function draw_text() {
  const pending = pending_text();
  const caret = st.text.length + pending.length;
  if (!is_textarea) {
    box.innerText = st.text + pending + "|" + st.after; // a plain element can't show a caret
    return;
  }
  box.value = st.text + pending + st.after;
  if (st.selection && !pending) box.setSelectionRange(...st.selection);
  else box.setSelectionRange(caret, caret);
  // A multi-tap character not yet confirmed is shown like a word being typed.
  // (Punctuation can remove the space before it, so compare from the start.)
  let cut = st.text.length;
  if (st.tap) for (cut = 0; cut < st.tap.base.length && st.tap.base[cut] === st.text[cut]; cut++);
  const before = st.text.slice(0, cut), waiting = st.text.slice(cut) + pending;
  // A trailing newline needs something after it, or the last empty line has no height.
  view.replaceChildren(before, span("pending", waiting), span("caret", ""), st.after + "\u200b");
  const c = view.querySelector(".caret"), line = c.offsetHeight;
  if (c.offsetTop < box.scrollTop) box.scrollTop = c.offsetTop;
  else if (c.offsetTop + line > box.scrollTop + box.clientHeight) box.scrollTop = c.offsetTop + line - box.clientHeight;
  view.scrollTop = box.scrollTop;
  const caps = ["", "Aa", "AA"][st.caps];
  prompt.textContent = st.input?.prompt ?? "";
  prompt.hidden = !st.input;
  box.parentElement.classList.toggle("input-mode", !!st.input);
  mark.textContent = (st.lang === "en" ? "EN" : "中") + (st.lang === "en" && caps ? " · " + caps : "");
  const [n_chars, n_words] = counts();
  count.textContent = plural(n_chars, "char") + " · " + plural(n_words, "word");
  // Keep the text clear of the marks (a strip at the top; at the bottom in the side layout).
  box.parentElement.style.setProperty("--mark-h", mark.parentElement.offsetHeight + "px");
  sync?.send_state(current_sync_state());
}

// ------------------------------------------------------------ cross-browser sync

function current_sync_state() {
  if (st.input?.stash) {
    const { full, pos } = st.input.stash;
    return { before: full.slice(0, pos), waiting: "", after: full.slice(pos) };
  }
  const pending = pending_text();
  let cut = st.text.length;
  if (st.tap) for (cut = 0; cut < st.tap.base.length && st.tap.base[cut] === st.text[cut]; cut++);
  return { before: st.text.slice(0, cut), waiting: st.text.slice(cut) + pending, after: st.after };
}

function update_url_room(room) {
  if (!globalThis.history?.replaceState || !globalThis.location) return;
  const u = new URL(location.href);
  if (room) u.searchParams.set("room", room);
  else u.searchParams.delete("room");
  history.replaceState(null, "", u.toString());
}

function build_display_url(room) {
  const u = new URL("./display.html", location.href);
  u.searchParams.set("room", room);
  const broker = new URLSearchParams(location.search).get("broker");
  if (broker) u.searchParams.set("broker", broker);
  return u.toString();
}

async function copy_any(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const ta = Object.assign(document.createElement("textarea"), { value: text });
    ta.style.cssText = "position:fixed;opacity:0;left:-9999px";
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

let sync_modal = null, sync_room_input = null, sync_status_el = null;
let sync_start_btn = null, sync_copy_btn = null, sync_stop_btn = null;
let last_sync_status = { active: false, room: "", connected: false };

function render_sync_status(status) {
  last_sync_status = status;
  const { active, room, connected } = status;
  if (sync_btn) {
    if (!active) {
      sync_btn.textContent = "⇄ 同步";
      sync_btn.dataset.sync = "off";
    } else if (connected) {
      sync_btn.textContent = "● " + room;
      sync_btn.dataset.sync = "on";
    } else {
      sync_btn.textContent = "… " + room;
      sync_btn.dataset.sync = "wait";
    }
    if (mark?.parentElement && box?.parentElement) {
      box.parentElement.style.setProperty("--mark-h", mark.parentElement.offsetHeight + "px");
    }
  }
  if (sync_status_el) {
    if (!active) sync_status_el.textContent = "尚未開啟跨瀏覽器同步。";
    else if (connected) sync_status_el.textContent = `已連線（房間碼 ${room}），打字即時同步中。`;
    else sync_status_el.textContent = `正在連線至房間 ${room}…`;
  }
  if (sync_start_btn) sync_start_btn.textContent = active ? "套用房間碼" : "開始同步（本頁打字）";
  if (sync_stop_btn) sync_stop_btn.hidden = !active;
}

const sync = create_sync({
  role: "typer",
  on_status: render_sync_status,
});

function ensure_sync_modal() {
  if (sync_modal || !document.body) return;
  sync_modal = document.createElement("div");
  sync_modal.className = "sync-backdrop";
  sync_modal.hidden = true;
  sync_modal.innerHTML = `
    <div class="sync-modal" role="dialog" aria-modal="true" aria-labelledby="typer-sync-title">
      <div class="sync-modal-head">
        <strong id="typer-sync-title">雙瀏覽器同步顯示</strong>
        <button type="button" class="sync-close" id="typer-sync-close" aria-label="關閉">✕</button>
      </div>
      <p class="sync-desc">另一個瀏覽器開啟「顯示端網址」或輸入相同房間碼，即可只顯示同步打的字。</p>
      <div class="sync-row">
        <input type="text" id="typer-sync-room" inputmode="numeric" maxlength="32" placeholder="例如 8888" />
        <button type="button" class="sync-mini-btn" id="typer-sync-rand">隨機</button>
      </div>
      <div class="sync-status" id="typer-sync-status"></div>
      <div class="sync-actions">
        <button type="button" class="sync-btn primary" id="typer-sync-start">開始同步（本頁打字）</button>
        <button type="button" class="sync-btn" id="typer-sync-copy">複製顯示端網址</button>
        <button type="button" class="sync-btn" id="typer-sync-display">切換本頁為純顯示端</button>
        <button type="button" class="sync-btn danger" id="typer-sync-stop" hidden>停止同步</button>
      </div>
    </div>
  `;
  document.body.append(sync_modal);

  sync_room_input = sync_modal.querySelector("#typer-sync-room");
  sync_status_el = sync_modal.querySelector("#typer-sync-status");
  sync_start_btn = sync_modal.querySelector("#typer-sync-start");
  sync_copy_btn = sync_modal.querySelector("#typer-sync-copy");
  sync_stop_btn = sync_modal.querySelector("#typer-sync-stop");

  const start_with_input = () => {
    const room = normalize_room(sync_room_input.value) || random_room();
    sync_room_input.value = room;
    save("sync_room", room);
    save("sync_on", "1");
    update_url_room(room);
    sync.set_room(room);
    sync.send_state(current_sync_state(), true);
    return room;
  };

  sync_modal.querySelector("#typer-sync-rand").addEventListener("click", () => {
    sync_room_input.value = random_room();
  });

  sync_start_btn.addEventListener("click", () => {
    start_with_input();
  });

  let copy_timer = null;
  sync_copy_btn.addEventListener("click", async () => {
    const room = start_with_input();
    const ok = await copy_any(build_display_url(room));
    sync_copy_btn.textContent = ok ? "已複製顯示端網址 ✓" : "複製失敗，請手動改用房間碼 " + room;
    if (copy_timer) clearTimeout(copy_timer);
    copy_timer = setTimeout(() => {
      sync_copy_btn.textContent = "複製顯示端網址";
    }, 1800);
  });

  sync_modal.querySelector("#typer-sync-display").addEventListener("click", () => {
    const room = normalize_room(sync_room_input.value) || sync.get_room() || random_room();
    save("sync_room", room);
    location.href = build_display_url(room);
  });

  sync_stop_btn.addEventListener("click", () => {
    save("sync_on", "0");
    update_url_room("");
    sync.set_room("");
    close_sync_modal();
  });

  sync_modal.querySelector("#typer-sync-close").addEventListener("click", close_sync_modal);
  sync_modal.addEventListener("click", (e) => {
    if (e.target === sync_modal) close_sync_modal();
  });
  sync_room_input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      start_with_input();
    }
  });
}

function open_sync_modal() {
  ensure_sync_modal();
  if (!sync_modal) return;
  let saved = "";
  try { saved = normalize_room(localStorage.getItem("sync_room")); } catch {}
  sync_room_input.value = sync.get_room() || saved || random_room();
  render_sync_status(last_sync_status);
  sync_modal.hidden = false;
}

function close_sync_modal() {
  if (!sync_modal) return;
  sync_modal.hidden = true;
  if (is_textarea) box.focus({ preventScroll: true });
}

// The user tapped somewhere in the text (or used arrow keys): move the cursor there.
function cursor_moved() {
  if (!is_textarea) return;
  const p = box.selectionStart;
  if (st.en_buf || zh_composing()) return draw_text(); // keep the cursor while a word is being typed
  if (box.selectionStart !== box.selectionEnd) { // remembered for Opt and Export
    st.selection = [box.selectionStart, box.selectionEnd];
    return;
  }
  st.selection = null;
  if (p === st.text.length) return;
  st.just_done = false;
  const full = st.text + st.after;
  st.text = full.slice(0, p);
  st.after = full.slice(p);
  st.tap = null;
  clear_filter_cache();
  refresh_cands();
  draw();
}

function draw() {
  if (st.list) relist(st.list, st.list); // a new line gets its prefix; numbers follow the lines
  draw_buttons();
  draw_text();
}

document.querySelectorAll(".btn").forEach((button) => {
  button.addEventListener("pointerdown", (e) => e.preventDefault()); // keep the caret in the text box
  button.addEventListener("click", () => {
    const row = Number(button.id[0]), col = Number(button.id[1]);
    track(() => {
      if (st.expanded) on_expanded(row * 5 + col);
      else if (row === 0) on_candidate(col);
      else on_key(button.id, layout()[row - 1][col]);
    });
    draw();
  });
});

// Computer keyboard: each on-screen key is a block of 4 physical keys.
//   [12qw] [34er] [56ty] [78ui] [90op]
//   [aszx] [dfcv] [ghbn] [jkm,] [l;./]
// While a word is being typed (or the list is open), the arrow keys move the
// highlight through the candidates and Space takes the highlighted one.
// Otherwise the arrows move the text cursor and Space is the ␣ key.
// By key position (e.code), so it works with any keyboard layout or input method.
const KEYBOARD = {};
[
  ["10", "Digit1 Digit2 KeyQ KeyW"], ["11", "Digit3 Digit4 KeyE KeyR"], ["12", "Digit5 Digit6 KeyT KeyY"],
  ["13", "Digit7 Digit8 KeyU KeyI"], ["14", "Digit9 Digit0 KeyO KeyP"],
  ["20", "KeyA KeyS KeyZ KeyX"], ["21", "KeyD KeyF KeyC KeyV"], ["22", "KeyG KeyH KeyB KeyN"],
  ["23", "KeyJ KeyK KeyM Comma"], ["24", "KeyL Semicolon Period Slash"],
].forEach(([id, codes]) => codes.split(" ").forEach((c) => (KEYBOARD[c] = id)));

const ARROW = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -X_COLS, ArrowDown: X_COLS };

// Move the highlight by d; the list opens when it leaves the bar, and closes
// when it goes up out of the list's first row.
function move_sel(d) {
  const n = st.cands.length;
  if (st.expanded && d < 0 && st.sel + d < 0 && st.xpage === 0) {
    st.expanded = false;
    return;
  }
  st.sel = Math.max(0, Math.min(n - 1, st.sel + d));
  st.sel_moved = true;
  if (!st.expanded && st.sel >= per_page()) st.expanded = true;
  if (st.expanded) st.xpage = Math.floor(st.sel / X_PER);
}

// Arrows browse candidates while a word is being typed, while the list is
// open, right after a word is finished (the next-word suggestions), and
// before the first word of the text or of a line.
function composing() {
  return !!st.en_buf || (st.lang === "zh" && zh_composing());
}
function picking() {
  if (st.mode !== "main" || !st.cands.length) return false;
  // First word of the text or of a new line, at the end: no cursor to move anyway.
  const line_start = (st.text === "" || st.text.endsWith("\n")) && st.after === "";
  return st.expanded || composing() || st.just_done || line_start;
}

document.addEventListener("keydown", (e) => {
  if (sync_modal && !sync_modal.hidden) {
    if (e.key === "Escape") {
      e.preventDefault();
      close_sync_modal();
    }
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return; // leave Ctrl+C and the like alone
  // Space takes a suggestion only once the arrows have picked one, so a
  // plain Space after a word still types a space.
  const space_picks = st.expanded || composing() || st.sel_moved;
  if ((e.code in ARROW || (e.code === "Space" && space_picks)) && picking()) {
    e.preventDefault();
    if (e.code === "Space") {
      if (e.repeat) return;
      track(() => commit(st.cands[st.sel]));
      refresh_cands();
    } else move_sel(ARROW[e.code]);
    st.tap = null;
    return draw();
  }
  if (e.code === "Space") { // the ␣ key of the current layout, if it has one
    e.preventDefault();
    const pos = [0, 1].flatMap((r) => [0, 1, 2, 3, 4].map((c) => [r, c])).find(([r, c]) => layout()[r][c].act === "space");
    if (pos && !e.repeat && !st.expanded) $("" + (pos[0] + 1) + pos[1]).click();
    return;
  }
  const id = KEYBOARD[e.code];
  if (!id) return;
  e.preventDefault();
  if (e.repeat) return; // holding a key would cycle multi-tap or delete too fast
  const el = $(id);
  el.classList.add("pressed"); // show which key was hit
  setTimeout(() => el.classList.remove("pressed"), 120);
  el.click();
});

if (is_textarea) {
  for (const ev of ["click", "keyup", "select"]) box.addEventListener(ev, cursor_moved);
  box.focus({ preventScroll: true });
}

addEventListener?.("resize", draw);
document.fonts?.ready.then(draw); // refit once web fonts have loaded

const init_room = normalize_room(new URLSearchParams(globalThis.location?.search ?? "").get("room"));
if (init_room) {
  save("sync_room", init_room);
  save("sync_on", "1");
  sync.set_room(init_room);
} else {
  let resume_on = false, saved_room = "";
  try {
    resume_on = localStorage.getItem("sync_on") === "1";
    saved_room = normalize_room(localStorage.getItem("sync_room"));
  } catch {}
  if (resume_on && saved_room) {
    update_url_room(saved_room);
    sync.set_room(saved_room);
  }
}

refresh_cands();
draw(); // module scripts run after the page is parsed
