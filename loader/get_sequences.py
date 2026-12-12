"""Build data/curated/en_keyed.json (words and bigrams) and
data/curated/en_ngrams.json (longer contexts, for next-word and phrase
prediction) from the Tatoeba English sentences (run download_data.py first).

Usage:
  python get_sequences.py              # every sentence
  python get_sequences.py --holdout    # leave out sentences whose id ends in 0,
                                       # for tune_en_rank.py --every 10 --offset 0
  python get_sequences.py --order 4    # contexts of up to 3 words (default 3: two words)

en_ngrams.json (optional for the app; without it en_rank uses bigrams only):
  {"order": 3,
   "tot":  {"i": [n, t], "<s> i": [n, t], ...}   for every context kept: how often
            it was seen (n) and how many different words followed it (t), before
            pruning, so the app knows how much to trust it (Witten-Bell)
   "next": {"<s> i": {"don't": 2210, ...}, ...}  words after 2+ word contexts,
            most frequent first; 1-word contexts are en_keyed.json's "next"}
"""
import argparse
import json
import os
import re
import unicodedata


def strip_accents(s):
    return "".join(
        c for c in unicodedata.normalize("NFD", s) if unicodedata.category(c) != "Mn"
    )


DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data")
START_TOKEN = "<s>"
BIGRAM_THRESHOLD = 0.001
STOCK_NAMES = {
    "tom",
    "mary",
    "sami",
    "ziri",
    "yanni",
    "rima",
    "layla",
    "skura",
    "mennad",
    "algeria",
    "berber",
    "fadil",
    "kabyle",
    "kabylie",
    "baya",
    "boston",
}
LETTER_WORDS = {"a", "i"}
APOSTROPHE_STARTS = {"tis", "twas", "cause", "em"}
NAME_CAP = 1000
NGRAM_MIN_CONTEXT = 20  # keep a 2+ word context only if seen this often
NGRAM_MIN_COUNT = 3  # ... and a word after it only if seen this often
NGRAM_THRESHOLD = 0.002  # ... and at least this share of the context
TARGETS = {}

# 7-key layout (same as en_maps in maps.js): key number for each letter.
# Apostrophes and hyphens go on the function key "-".
KEY_GROUPS = ["abcd", "efgh", "ijksz", "lmn", "opqr", "t", "uvwxy"]
KEY_OF = {c: str(i + 1) for i, g in enumerate(KEY_GROUPS) for c in g}
KEY_OF["'"] = KEY_OF["-"] = "-"
# Shown with a period after them ("Mr."); the period is not typed.
TITLES = {"mr", "mrs", "ms", "dr", "st", "jr", "sr", "vs"}
TITLE_PERIOD = re.compile(r"\b(" + "|".join(TITLES) + r")\.", re.IGNORECASE)


def by_count(d):
    return dict(sorted(d.items(), key=lambda x: (-x[1], x[0])))


def shown_form(word):
    """How a word appears in the candidate bar: titles get their period ("Mr.")."""
    return word + "." if word.lower() in TITLES else word


def build_keyed(words, bigrams):
    """en_keyed.json, the only file the web app loads:
      {"exact": [[code, {word: count}], ...],
       "next":  {"<s>": {"I": 317913, ...}, "i": {"don't": 17200, ...}, ...}}
    - "exact": every word under its 7-key code, sorted by code, words most
      frequent first. A list, not an object, because JS would move number-like
      keys such as "1" or "13" to the front of an object.
    - "next": the words that follow each word (bigrams), keyed by the previous
      word in lower case ("<s>" = start of a sentence), most frequent first.
    """
    exact = {}
    for word, count in words.items():
        code = "".join(KEY_OF[c] for c in word.lower().lstrip("'"))
        exact.setdefault(code, {})[shown_form(word)] = count
    following = {}
    for prev, nexts in bigrams.items():
        key = prev if prev == START_TOKEN else prev.lower()
        bucket = following.setdefault(key, {})
        for word, count in nexts.items():
            bucket[shown_form(word)] = count
    return {
        "exact": [[code, by_count(exact[code])] for code in sorted(exact)],
        "next": {k: by_count(following[k]) for k in sorted(following)},
    }


def is_test(line_id):
    return line_id.isdigit() and int(line_id) % 10 == 0


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--holdout", action="store_true", help="leave out sentences whose id ends in 0")
    ap.add_argument("--order", type=int, default=3, help="longest n-gram (3 = two words of context)")
    args = ap.parse_args()
    with open(
        os.path.join(DATA_DIR, "raw", "tatoeba", "eng_sentences.tsv"),
        "r",
        encoding="utf-8",
    ) as f:
        sents = []
        for line in f:
            if args.holdout and is_test(line.split("\t", 1)[0]):
                continue
            stripped = (
                strip_accents(line.strip().split("\t")[2])
                .strip()
                .replace("’", "'")
                .replace("‘", "'")
                .replace("´", "'")
                .replace("`", "'")
            )
            # "Mr. Smith": drop the title's period so it doesn't split the sentence
            stripped = TITLE_PERIOD.sub(r"\1", stripped)
            spl = [i for i in re.split(r"[^A-Za-z'\- ]+", stripped) if i.strip() != ""]
            sents.extend(spl)
        unigrams = {}
        bigrams = {}
        ngrams = {}  # "w1 w2" -> {word: count}, contexts of 2..order-1 words
        for sent in sents:
            first = True
            prev = START_TOKEN
            hist = [START_TOKEN]
            for word in sent.split():
                lower = word.lower()
                if lower in TARGETS:
                    print(sent)
                if (lower[0] == "'" and lower[1:] not in APOSTROPHE_STARTS) or lower[
                    0
                ] == "-":
                    lower = lower[1:]
                    word = word[1:]
                if len(lower) <= 1 and lower not in LETTER_WORDS:
                    prev = START_TOKEN
                    hist = [START_TOKEN]
                    continue
                if lower[-1] == "-":
                    lower = lower[:-1]
                    word = word[:-1]
                if len(lower) <= 1 and lower not in LETTER_WORDS:
                    prev = START_TOKEN
                    hist = [START_TOKEN]
                    continue
                if lower == lower.upper():
                    prev = START_TOKEN
                    hist = [START_TOKEN]
                    continue
                if lower in unigrams:
                    unigrams[lower][0] += 1
                else:
                    unigrams[lower] = [1, {}]
                if not first:
                    unigrams[lower][1][word] = unigrams[lower][1].get(word, 0) + 1
                if prev not in bigrams:
                    bigrams[prev] = {}
                bigrams[prev][lower] = bigrams[prev].get(lower, 0) + 1
                for k in range(2, args.order):
                    if len(hist) >= k:
                        d = ngrams.setdefault(" ".join(hist[-k:]), {})
                        d[lower] = d.get(lower, 0) + 1
                hist = (hist + [lower])[-(args.order - 1):]
                prev = lower
                first = False
        for i, value in unigrams.items():
            if i.split("'")[0] in STOCK_NAMES:
                unigrams[i][0] = min(value[0], NAME_CAP)
        filtered_words = {
            max(i[1][1].items(), key=lambda x: x[1])[0]: i[1][0]
            for i in sorted(unigrams.items(), key=lambda x: -x[1][0])
            if i[1][0] > 10 and sum(i[1][1].values()) > 10
        }
        filtered_cases = {i.lower(): i for i in filtered_words}
        filtered_cases[START_TOKEN] = START_TOKEN
        filtered_bigrams = {
            filtered_cases[i]: {
                filtered_cases[j1]: j2
                for j1, j2 in j.items()
                if j1 in filtered_cases
                and j1.split("'")[0] not in STOCK_NAMES
                and j2
                >= max(
                    2,
                    BIGRAM_THRESHOLD
                    * filtered_words.get(filtered_cases[i], len(sents)),
                )
            }
            for i, j in bigrams.items()
            if i in filtered_cases
        }
        final_bigrams = {
            k: v for k, v in filtered_bigrams.items() if sum(v.values()) >= 50
        }
        folder = os.path.join(DATA_DIR, "curated")
        os.makedirs(folder, exist_ok=True)
        keyed = build_keyed(filtered_words, final_bigrams)
        out_file = os.path.join(folder, "en_keyed.json")
        with open(out_file, "w", encoding="utf-8", newline="\n") as f:
            json.dump(keyed, f, separators=(",", ":"))
        n_next = sum(len(v) for v in keyed["next"].values())
        print(f"{len(filtered_words)} words under {len(keyed['exact'])} key codes, "
              f"{n_next} bigrams after {len(keyed['next'])} words -> {os.path.abspath(out_file)}")

        # Longer contexts. Words in a context are lower case, like "next".
        known = set(filtered_cases)  # lower-case words kept, and <s>
        tot = {}
        for prev, nexts in bigrams.items():  # 1-word contexts: totals for en_keyed's "next"
            if prev in known and prev.lower() in keyed["next"] or prev == START_TOKEN:
                tot[prev if prev == START_TOKEN else prev.lower()] = [sum(nexts.values()), len(nexts)]
        longer = {}
        for ctx, nexts in ngrams.items():
            n = sum(nexts.values())
            if n < NGRAM_MIN_CONTEXT or not all(w in known for w in ctx.split(" ")):
                continue
            kept = {
                shown_form(filtered_cases[w]): c
                for w, c in nexts.items()
                if w in filtered_cases
                and w.split("'")[0] not in STOCK_NAMES
                and c >= max(NGRAM_MIN_COUNT, NGRAM_THRESHOLD * n)
            }
            tot[ctx] = [n, len(nexts)]
            if kept:
                longer[ctx] = by_count(kept)
        ngram_file = os.path.join(folder, "en_ngrams.json")
        with open(ngram_file, "w", encoding="utf-8", newline="\n") as f:
            json.dump({"order": args.order, "tot": tot, "next": {k: longer[k] for k in sorted(longer)}},
                      f, separators=(",", ":"))
        print(f"{sum(len(v) for v in longer.values())} n-grams after {len(longer)} contexts of 2-"
              f"{args.order - 1} words, {len(tot)} context totals -> {os.path.abspath(ngram_file)} "
              f"({os.path.getsize(ngram_file) / 1e6:.1f} MB)")
