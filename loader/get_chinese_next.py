#!/usr/bin/env python3
"""Count which word follows which in the Tatoeba Chinese sentences, for
next-word prediction and phrase conversion in the web app. Standard library
only. Run get_chinese_sequences.py and get_chinese_corpus.py first.

Usage:
  python get_chinese_next.py             # all sentences -> data/curated/zh_next.json
  python get_chinese_next.py --holdout   # leave every 10th sentence out, for tune_zh_rank.py
  python get_chinese_next.py --min 1     # keep pairs seen once (default: 2)

Each sentence is split into McBopomofo words the same way the web app
converts typed syllables (the most likely split by word counts), then every
pair of neighbouring words is counted. A run of Chinese characters starts
with "<s>": punctuation, digits and Latin letters break the run, as the web
app's context also stops there.

zh_next.json:
  {"lam": 0.5,                         weight of the word pairs (tune_zh_rank.py --write sets it)
   "next": {"<s>": {"我": 812, ...},   words seen after each word, most frequent first
            "我": {"想": 95, ...}, ...}}

--holdout also writes data/raw/tatoeba/cmn_tw_test.tsv (the left-out sentences).
Re-run without --holdout after tuning, so the app gets every sentence.
"""
import argparse
import json
import math
import os
import sys
import zlib

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
KEYED_FILE = os.path.join(ROOT, "data", "curated", "zh_keyed.json")
NEXT_FILE = os.path.join(ROOT, "data", "curated", "zh_next.json")
TATOEBA = os.path.join(ROOT, "data", "raw", "tatoeba")
MAX_WORD = 8
DEFAULT_LAM = 0.5

# Tatoeba's stock characters and places (as in get_sequences.py STOCK_NAMES for English):
# they fill a large share of the example sentences, so no word pair leads *to*
# them, or the app would offer 湯姆 and 瑪麗 at the start of every sentence.
# Pairs *after* them (湯姆說) are kept. They are matched before splitting
# into words, so a name McBopomofo doesn't know isn't split into pieces.
# The run prints the words most over-represented in Tatoeba compared with
# McBopomofo; add any other name you find there.
STOCK_NAMES = {
    "湯姆", "湯米", "瑪麗", "瑪莉", "瑪利", "約翰", "傑克", "愛麗絲", "艾麗斯", "肯",
    "比爾", "鮑勃", "吉姆", "露西", "珍", "邁克", "麥克", "南希", "保羅", "喬治",
    "伊莉莎白", "凱特", "艾倫", "薩米", "萊拉", "莉拉", "法迪爾", "雅尼", "麗瑪",
    "梅納德", "史庫拉", "賽米", "蕾拉", "莎米", "茲里", "貝蒂",
    # Tatoeba's favourite places and topics (English caps algeria and berber too)
    "波士頓", "阿爾及利亞", "世界語",
}


def is_han(ch):
    o = ord(ch)
    return 0x3400 <= o <= 0x9FFF or 0xF900 <= o <= 0xFAFF or 0x20000 <= o <= 0x2FA1F


def load_counts():
    """{word: best count} from zh_keyed.json (same as the web app's zh_count)."""
    with open(KEYED_FILE, encoding="utf-8") as f:
        keyed = json.load(f)
    counts = {}
    for _, words in keyed["exact"]:
        for w, c in words.items():
            if counts.get(w, -1) < c:
                counts[w] = c
    return counts


def segmenter(counts):
    total = sum(c + 1 for c in counts.values())
    logp = {w: math.log((c + 1) / total) for w, c in counts.items()}
    unknown = math.log(0.5 / total)

    names = sorted(STOCK_NAMES, key=len, reverse=True)

    def split(run):
        """Dictionary words of a run, stock names kept whole."""
        for name in names:
            if name in run:
                i = run.index(name)
                return split(run[:i]) + [name] + split(run[i + len(name):])
        return split_words(run)

    def split_words(run):
        """Most likely split of a run of Chinese characters into dictionary words."""
        n = len(run)
        best = [(0.0, 0)] + [(-math.inf, 0)] * n
        for j in range(1, n + 1):
            for i in range(max(0, j - MAX_WORD), j):
                w = run[i:j]
                lp = logp.get(w, unknown if j - i == 1 else None)
                if lp is None:
                    continue
                s = best[i][0] + lp
                if s > best[j][0]:
                    best[j] = (s, i)
        words, j = [], n
        while j > 0:
            i = best[j][1]
            words.append(run[i:j])
            j = i
        return words[::-1]

    return split


def han_runs(text):
    run = []
    for ch in text:
        if is_han(ch):
            run.append(ch)
        elif run:
            yield "".join(run)
            run = []
    if run:
        yield "".join(run)


def is_test(sid):
    return zlib.crc32(sid.encode()) % 10 == 0


def read_corpus():
    path = os.path.join(TATOEBA, "cmn_tw.tsv")
    if not os.path.exists(path):
        sys.exit(f"missing {path}: run get_chinese_corpus.py first")
    with open(path, encoding="utf-8") as f:
        for line in f:
            parts = line.rstrip("\n").split("\t")
            if len(parts) == 3:
                yield parts


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--holdout", action="store_true", help="leave every 10th sentence out for testing")
    p.add_argument("--min", type=int, default=2, help="drop word pairs seen fewer times (default 2)")
    a = p.parse_args()

    counts = load_counts()
    split = segmenter(counts)
    pairs = {}
    test_rows = []
    n_sent = n_words = 0
    seen = {}  # word -> times in the corpus, to spot names
    for sid, kind, text in read_corpus():
        if a.holdout and is_test(sid):
            test_rows.append(f"{sid}\t{kind}\t{text}")
            continue
        n_sent += 1
        for run in han_runs(text):
            prev = "<s>"
            for w in split(run):
                seen[w] = seen.get(w, 0) + 1
                if w in STOCK_NAMES:  # no pair leads to a stock name; pairs after it are kept
                    prev = w
                    continue
                if w not in counts:  # a character the IME can't type
                    prev = "<s>"
                    continue
                d = pairs.setdefault(prev, {})
                d[w] = d.get(w, 0) + 1
                prev = w
                n_words += 1

    lam = DEFAULT_LAM
    if os.path.exists(NEXT_FILE):  # keep a tuned weight
        try:
            with open(NEXT_FILE, encoding="utf-8") as f:
                lam = json.load(f).get("lam", lam)
        except (OSError, ValueError):
            pass

    kept = {}
    n_pairs = 0
    for prev in sorted(pairs):
        d = {w: c for w, c in pairs[prev].items() if c >= a.min}
        if d:
            kept[prev] = dict(sorted(d.items(), key=lambda x: (-x[1], x[0])))
            n_pairs += len(d)
    os.makedirs(os.path.dirname(NEXT_FILE), exist_ok=True)
    with open(NEXT_FILE, "w", encoding="utf-8", newline="\n") as f:
        json.dump({"lam": lam, "next": kept}, f, ensure_ascii=False, separators=(",", ":"))
    print(f"{n_sent} sentences, {n_words} words -> {n_pairs} word pairs after {len(kept)} words "
          f"(seen {a.min}+ times), lam {lam} -> {os.path.abspath(NEXT_FILE)}")
    total_seen = sum(seen.values()) or 1
    total_dict = sum(c + 1 for c in counts.values())
    over = sorted((w for w, n in seen.items() if n >= 20 and w not in STOCK_NAMES and len(w) > 1),
                  key=lambda w: -(seen[w] / total_seen) / ((counts.get(w, 0) + 1) / total_dict))[:30]
    print("Most over-represented in Tatoeba (names to add to STOCK_NAMES?):")
    print("  " + " ".join(f"{w}{seen[w]}" for w in over))
    if a.holdout:
        test = os.path.join(TATOEBA, "cmn_tw_test.tsv")
        with open(test, "w", encoding="utf-8", newline="\n") as f:
            f.write("\n".join(test_rows) + "\n")
        print(f"{len(test_rows)} test sentences -> {os.path.abspath(test)}")


if __name__ == "__main__":
    main()
