#!/usr/bin/env python3
"""Turn the Tatoeba Chinese sentences into Taiwan Traditional Chinese, and
report how good the conversion is. Standard library only (no OpenCC program:
this reads OpenCC's own dictionary tables). Run download_chinese_corpus.py first.

Usage:
  python get_chinese_corpus.py               # data/raw/tatoeba/cmn_sentences.tsv
  python get_chinese_corpus.py --cc0         # the CC0 subset instead
  python get_chinese_corpus.py --chain s2tw  # Simplified: characters only, no Taiwan vocabulary

Writes (both in data/raw, not shipped with the app):
  tatoeba/cmn_tw.tsv       id<TAB>script<TAB>sentence   script = T (written in
                           Traditional), S (converted from Simplified) or N
                           (the same in both scripts)
  tatoeba/cmn_tw_report.txt  the report printed at the end

How each sentence is handled:
  - Each sentence is classed by its characters: ones that exist only in
    Simplified (STCharacters changes them) or only in Traditional
    (TSCharacters changes them). Mixed sentences are dropped.
  - Simplified sentences go through OpenCC's s2twp chain: STPhrases +
    STCharacters (longest match first), then TWPhrases + TWVariantsPhrases +
    TWVariants (Taiwan vocabulary and character forms). Traditional and
    neutral sentences only get the Taiwan character forms (TWVariants...),
    never vocabulary changes, since they were written that way.
  - Sentences with a Chinese character McBopomofo can't type (not in
    zh_keyed.json, e.g. non-Big5 or a conversion mistake) are dropped.

Quality check: every sentence written in Traditional is converted to
Simplified (TSPhrases + TSCharacters) and back with the same chain used for
Simplified sentences. How often that gives the original back estimates how
often the Simplified sentences were converted right. It is reported twice:
characters only (s2tw) and with Taiwan vocabulary (s2twp), plus the most
common mistakes, so you can judge whether TWPhrases helps or hurts.

Close to OpenCC's s2twp, not identical: OpenCC also uses a phrase table it
generates at build time (STPhrases_GeneratedFromRegionalPhrases), which is not
in its repository as text, and segments with its own matcher.

Licenses: Tatoeba sentences are CC BY 2.0 FR (CC0 1.0 for the --cc0 file);
OpenCC's tables are Apache 2.0. Only counts derived from the sentences
(zh_next.json) are shipped, as for English. Both licenses allow that and are
compatible with GPLv3; credit both in THIRD_PARTY_NOTICES.md.
"""
import argparse
import collections
import difflib
import json
import os
import sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
RAW = os.path.join(ROOT, "data", "raw")
OPENCC = os.path.join(RAW, "opencc")
TATOEBA = os.path.join(RAW, "tatoeba")
KEYED_FILE = os.path.join(ROOT, "data", "curated", "zh_keyed.json")


def is_han(ch):
    o = ord(ch)
    return 0x3400 <= o <= 0x9FFF or 0xF900 <= o <= 0xFAFF or 0x20000 <= o <= 0x2FA1F


def load_table(*names):
    """{key: first value} from OpenCC .txt tables; later files don't override earlier ones."""
    table = {}
    for name in names:
        path = os.path.join(OPENCC, name)
        if not os.path.exists(path):
            sys.exit(f"missing {path}: run download_chinese_corpus.py first")
        with open(path, encoding="utf-8") as f:
            for line in f:
                if line.startswith("#") or "\t" not in line:
                    continue
                key, vals = line.rstrip("\n").split("\t", 1)
                if key and vals and key not in table:
                    table[key] = vals.split(" ")[0]
    return table


class Converter:
    """Longest-match-first replacement through one table, like an OpenCC conversion step."""

    def __init__(self, table):
        self.table = table
        self.lengths = sorted({len(k) for k in table}, reverse=True)

    def __call__(self, text):
        out, i, n = [], 0, len(text)
        while i < n:
            for L in self.lengths:
                if i + L <= n and text[i:i + L] in self.table:
                    out.append(self.table[text[i:i + L]])
                    i += L
                    break
            else:
                out.append(text[i])
                i += 1
        return "".join(out)


class OpenCC:
    def __init__(self):
        st_chars = load_table("STCharacters.txt")
        ts_chars = load_table("TSCharacters.txt")
        self.normalize = Converter(load_table("CJK_Compatibility_Ideographs.txt"))
        self.s2t = Converter(load_table("STPhrases.txt", "STCharacters.txt"))
        self.tw_vocab = Converter(load_table("TWPhrases.txt", "TWVariantsPhrases.txt", "TWVariants.txt"))
        self.tw_forms = Converter(load_table("TWVariantsPhrases.txt", "TWVariants.txt"))
        self.t2s = Converter(load_table("TSPhrases.txt", "TSCharacters.txt"))
        self.simp_only = {k for k, v in st_chars.items() if len(k) == 1 and v != k}
        self.trad_only = {k for k, v in ts_chars.items() if len(k) == 1 and v != k} - self.simp_only

    def script(self, text):
        s = any(ch in self.simp_only for ch in text)
        t = any(ch in self.trad_only for ch in text)
        return "mixed" if s and t else "S" if s else "T" if t else "N"

    def s2tw(self, text):  # characters only
        return self.tw_forms(self.s2t(text))

    def s2twp(self, text):  # with Taiwan vocabulary
        return self.tw_vocab(self.s2t(text))


def typable_chars():
    if not os.path.exists(KEYED_FILE):
        sys.exit(f"missing {KEYED_FILE}: run get_chinese_sequences.py first")
    with open(KEYED_FILE, encoding="utf-8") as f:
        keyed = json.load(f)
    return {w for _, words in keyed["exact"] for w in words if len(w) == 1}


def read_sentences(path):
    """Yield (id, sentence, license or None). Newer Tatoeba exports may add columns."""
    with open(path, encoding="utf-8") as f:
        for line in f:
            parts = line.rstrip("\n").split("\t")
            if len(parts) >= 3:
                yield parts[0], parts[2].strip(), (parts[3] if len(parts) > 3 else None)


def diff_pairs(a, b):
    """Differing pieces between the original a and the round trip b: [(a_part, b_part)]."""
    sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
    return [(a[i1:i2], b[j1:j2]) for op, i1, i2, j1, j2 in sm.get_opcodes() if op != "equal"]


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--cc0", action="store_true", help="read cmn_sentences_CC0.tsv")
    p.add_argument("--chain", choices=["s2twp", "s2tw"], default="s2twp",
                   help="conversion for Simplified sentences: s2twp (default, Taiwan vocabulary) or s2tw (characters only)")
    p.add_argument("--examples", type=int, default=30, help="mistakes to list in the report")
    a = p.parse_args()

    src = os.path.join(TATOEBA, "cmn_sentences_CC0.tsv" if a.cc0 else "cmn_sentences.tsv")
    if not os.path.exists(src):
        sys.exit(f"missing {src}: run download_chinese_corpus.py{' --cc0' if a.cc0 else ''} first")
    cc = OpenCC()
    ok_chars = typable_chars()

    stats = collections.Counter()
    licenses = collections.Counter()
    untypable = collections.Counter()
    rt = {"s2tw": [0, 0, collections.Counter()], "s2twp": [0, 0, collections.Counter()]}  # exact, chars wrong, mistakes
    rt_chars = 0
    out_rows = []

    for sid, text, lic in read_sentences(src):
        stats["sentences"] += 1
        licenses[lic or "(not listed: CC BY 2.0 FR for this file)" if not a.cc0 else lic or "CC0 1.0"] += 1
        text = cc.normalize(text)
        if not any(is_han(ch) for ch in text):
            stats["no Chinese characters"] += 1
            continue
        kind = cc.script(text)
        stats["script " + kind] += 1
        if kind == "mixed":
            continue
        if kind == "T":  # quality check: there and back
            orig = cc.tw_forms(text)
            simp = cc.t2s(orig)
            rt_chars += sum(1 for ch in orig if is_han(ch))
            for name, fn in (("s2tw", cc.s2tw), ("s2twp", cc.s2twp)):
                back = fn(simp)
                r = rt[name]
                if back == orig:
                    r[0] += 1
                else:
                    for x, y in diff_pairs(orig, back):
                        r[1] += max(len(x), len(y))
                        r[2][f"{x} -> {y}"] += 1
        tw = (cc.s2twp if a.chain == "s2twp" else cc.s2tw)(text) if kind == "S" else cc.tw_forms(text)
        bad = [ch for ch in tw if is_han(ch) and ch not in ok_chars]
        if bad:
            stats["dropped: character McBopomofo can't type"] += 1
            untypable.update(bad)
            continue
        stats["kept " + kind] += 1
        out_rows.append(f"{sid}\t{kind}\t{tw}")

    out = os.path.join(TATOEBA, "cmn_tw.tsv")
    with open(out, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(out_rows) + "\n")

    nT = stats["script T"]
    lines = [f"Source: {src}", f"Simplified sentences converted with: {a.chain}", ""]
    lines += [f"{k:45s} {v:8d}" for k, v in sorted(stats.items())]
    lines += ["", f"Kept {len(out_rows)} sentences -> {out}", ""]
    lines += ["Licenses in the file:"] + [f"  {k}: {v}" for k, v in licenses.most_common()]
    lines += ["", f"Conversion quality (round trip of the {nT} sentences written in Traditional,",
              f"{rt_chars} Chinese characters):"]
    for name in ("s2tw", "s2twp"):
        exact, wrong, mistakes = rt[name]
        lines.append(f"  {name:6s} sentences exactly right {exact / max(nT, 1):7.2%}   "
                     f"characters right {1 - wrong / max(rt_chars, 1):7.2%}")
    for name in ("s2tw", "s2twp"):
        lines += ["", f"Most common {name} mistakes (original -> converted, count):"]
        lines += [f"  {k}  {v}" for k, v in rt[name][2].most_common(a.examples)]
    lines += ["", "Most common characters McBopomofo can't type (sentences dropped):"]
    lines.append("  " + " ".join(f"{ch}{n}" for ch, n in untypable.most_common(40)))
    lines += ["", "Notes: a round-trip 'mistake' can also be a fair Taiwan choice (s2twp changes",
              "vocabulary such as 網路 vs 網絡); check the list above. Sentences already in",
              "Traditional are kept as written, so only the S sentences carry conversion errors."]
    report = "\n".join(lines)
    with open(os.path.join(TATOEBA, "cmn_tw_report.txt"), "w", encoding="utf-8", newline="\n") as f:
        f.write(report + "\n")
    print(report)


if __name__ == "__main__":
    main()
