#!/usr/bin/env python3
"""Measure and tune Chinese phrase conversion on held-out Tatoeba sentences.
Standard library only. A Python copy of the web app's conversion (ranker.js
convert(): word counts, word pairs from zh_next.json, the best BEAM splits
kept per syllable) types each test sentence as its syllables, converts them
in one go and compares the result with the sentence.

Usage (from the project root, after get_chinese_corpus.py):
  python loader/get_chinese_next.py --holdout   # word pairs without the test sentences
  python optimizer/tune_zh_rank.py              # print the table
  python optimizer/tune_zh_rank.py --write      # also save the best lam in zh_next.json
  python loader/get_chinese_next.py             # rebuild with every sentence (keeps lam)

Each run of Chinese characters is typed with full syllables (tones included),
read as its words' usual readings. lam = 0 is word counts only, i.e. the app
without zh_next.json. Reported per lam:
  chars     share of characters converted right
  runs      share of runs converted entirely right
  first     share of runs whose first word is right (what a quick pick needs)
"""
import argparse
import json
import math
import os
import sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
KEYED_FILE = os.path.join(ROOT, "data", "curated", "zh_keyed.json")
NEXT_FILE = os.path.join(ROOT, "data", "curated", "zh_next.json")
TEST_FILE = os.path.join(ROOT, "data", "raw", "tatoeba", "cmn_tw_test.tsv")
MAX_WORD = 8  # same as ranker.js
BEAM = 4
LAMS = [0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]


def is_han(ch):
    o = ord(ch)
    return 0x3400 <= o <= 0x9FFF or 0xF900 <= o <= 0xFAFF or 0x20000 <= o <= 0x2FA1F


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


class Model:
    def __init__(self):
        with open(KEYED_FILE, encoding="utf-8") as f:
            keyed = json.load(f)
        self.exact = {}  # code -> [words]
        self.count = {}  # word -> best count
        self.code = {}  # word -> code of its most frequent reading
        best = {}
        for code, words in keyed["exact"]:
            self.exact[code] = list(words)
            for w, c in words.items():
                if self.count.get(w, -1) < c:
                    self.count[w] = c
                if best.get(w, -1) < c:
                    best[w], self.code[w] = c, code
        self.total = sum(c + 1 for c in self.count.values())
        self.p = {w: (c + 1) / self.total for w, c in self.count.items()}
        with open(NEXT_FILE, encoding="utf-8") as f:
            nxt = json.load(f)
        self.lam0 = nxt.get("lam")
        self.next = nxt["next"]
        self.next_total = {k: sum(d.values()) for k, d in self.next.items()}

    def split(self, run):
        """Words of a test sentence (unigram split, as get_chinese_next.py does)."""
        n = len(run)
        best = [(0.0, 0)] + [(-math.inf, 0)] * n
        for j in range(1, n + 1):
            for i in range(max(0, j - MAX_WORD), j):
                w = run[i:j]
                if w not in self.p:
                    continue
                s = best[i][0] + math.log(self.p[w])
                if s > best[j][0]:
                    best[j] = (s, i)
        if best[n][0] == -math.inf:
            return None
        words, j = [], n
        while j > 0:
            i = best[j][1]
            words.append(run[i:j])
            j = i
        return words[::-1]

    def p_next(self, w, prev, lam):
        t = self.next_total.get(prev)
        if t and lam:
            return (1 - lam) * self.p[w] + lam * self.next[prev].get(w, 0) / t
        return self.p[w]

    def convert(self, syls, lam):
        n = len(syls)
        beams = [[(0.0, ["<s>"])]]
        for j in range(1, n + 1):
            by_last = {}
            for i in range(max(0, j - MAX_WORD), j):
                if not beams[i]:
                    continue
                cand = self.exact.get("".join(syls[i:j]))
                if not cand:
                    continue
                for lp0, words in beams[i]:
                    prev = words[-1]
                    for w in cand:
                        lp = lp0 + math.log(self.p_next(w, prev, lam))
                        b = by_last.get(w)
                        if b is None or lp > b[0]:
                            by_last[w] = (lp, words + [w])
            beams.append(sorted(by_last.values(), key=lambda x: -x[0])[:BEAM])
        return beams[n][0][1][1:] if beams[n] else None


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--write", action="store_true", help="save the best lam (by chars) in zh_next.json")
    p.add_argument("--limit", type=int, default=0, help="test at most this many sentences (0 = all)")
    a = p.parse_args()
    for path, how in ((TEST_FILE, "get_chinese_next.py --holdout"), (NEXT_FILE, "get_chinese_next.py --holdout"),
                      (KEYED_FILE, "get_chinese_sequences.py")):
        if not os.path.exists(path):
            sys.exit(f"missing {path}: run {how} first")

    m = Model()
    tests = []  # (syllable codes, words)
    with open(TEST_FILE, encoding="utf-8") as f:
        for line in f:
            parts = line.rstrip("\n").split("\t")
            if len(parts) != 3:
                continue
            for run in han_runs(parts[2]):
                words = m.split(run)
                if words:
                    syls = []
                    for w in words:
                        code = m.code[w]
                        s = []
                        for ch in code:  # a syllable ends in its tone letter
                            s.append(ch)
                            if ch in "abcde":
                                syls.append("".join(s))
                                s = []
                    tests.append((syls, words))
            if a.limit and len(tests) >= a.limit:
                break
    n_chars = sum(len(s) for s, _ in tests)
    print(f"{len(tests)} runs of Chinese text, {n_chars} characters (lam in zh_next.json: {m.lam0})")
    print(f"{'lam':>5} {'chars':>8} {'runs':>8} {'first':>8}")
    results = []
    for lam in LAMS:
        ok_chars = ok_runs = ok_first = 0
        for syls, words in tests:
            got = m.convert(syls, lam)
            if not got:
                continue
            want = "".join(words)
            text = "".join(got)
            ok_chars += sum(1 for x, y in zip(want, text) if x == y)
            ok_runs += text == want
            ok_first += text.startswith(words[0])
        r = (lam, ok_chars / max(n_chars, 1), ok_runs / max(len(tests), 1), ok_first / max(len(tests), 1))
        results.append(r)
        print(f"{r[0]:5.1f} {r[1]:8.2%} {r[2]:8.2%} {r[3]:8.2%}", flush=True)
    best = max(results, key=lambda r: (r[1], r[2]))
    print(f"best lam {best[0]} (chars {best[1]:.2%}; word counts only: {results[0][1]:.2%})")
    if a.write:
        with open(NEXT_FILE, encoding="utf-8") as f:
            nxt = json.load(f)
        nxt["lam"] = best[0]
        with open(NEXT_FILE, "w", encoding="utf-8", newline="\n") as f:
            json.dump(nxt, f, ensure_ascii=False, separators=(",", ":"))
        print(f"lam {best[0]} -> {os.path.abspath(NEXT_FILE)}")


if __name__ == "__main__":
    main()
