#!/usr/bin/env python3
"""Download the Chinese sentence data and the OpenCC conversion tables. Standard library only.

Usage:
  python download_chinese_corpus.py           # all Tatoeba Chinese (cmn) sentences (~2 MB download)
  python download_chinese_corpus.py --cc0     # public-domain (CC0) subset only
  python download_chinese_corpus.py --out DIR # save somewhere other than data/raw

Saved to data/raw/:
  tatoeba/cmn_sentences.tsv        id<TAB>cmn<TAB>sentence  (Simplified and Traditional mixed)
  opencc/*.txt, opencc/LICENSE     OpenCC's plain-text dictionaries. No OpenCC
                                   program is needed: get_chinese_corpus.py reads
                                   these tables itself.

Files that already exist are skipped. A stopped download resumes,
so you can re-run the same command any time.

Licenses (keep these credits in your NOTICE file):
  Tatoeba (https://tatoeba.org): CC BY 2.0 FR; the --cc0 file is CC0 1.0.
  OpenCC (https://github.com/BYVoid/OpenCC): Apache License 2.0. Only used to
  convert text; the tables themselves are not shipped with the app.
"""
import argparse
import os
import sys

from download_data import decompress, download

DEFAULT_OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "raw")

TATOEBA_BASE = "https://downloads.tatoeba.org/exports/per_language/cmn/"
TATOEBA_FULL = "cmn_sentences.tsv.bz2"
TATOEBA_CC0 = "cmn_sentences_CC0.tsv.bz2"

# Pinned to the master branch. Change "master" to a commit id to freeze the tables.
OPENCC_BASE = "https://raw.githubusercontent.com/BYVoid/OpenCC/master/"
OPENCC_FILES = [
    "data/dictionary/STCharacters.txt",       # Simplified -> Traditional, per character
    "data/dictionary/STPhrases.txt",          # ... per phrase (picks the right 发 -> 發/髮)
    "data/dictionary/TWPhrases.txt",          # mainland -> Taiwan vocabulary (软件 -> 軟體)
    "data/dictionary/TWVariants.txt",         # Taiwan character forms (裏 -> 裡)
    "data/dictionary/TWVariantsPhrases.txt",
    "data/dictionary/TSCharacters.txt",       # Traditional -> Simplified, for the quality check
    "data/dictionary/TSPhrases.txt",
    "data/dictionary/CJK_Compatibility_Ideographs.txt",
    "LICENSE",
]


def get_tatoeba(out_dir, cc0):
    folder = os.path.join(out_dir, "tatoeba")
    os.makedirs(folder, exist_ok=True)
    name = TATOEBA_CC0 if cc0 else TATOEBA_FULL
    archive = os.path.join(folder, name)
    tsv = archive[: -len(".bz2")]
    if os.path.exists(tsv):
        print(f"skip {os.path.basename(tsv)} (already there)")
        return True
    if not os.path.exists(archive):
        print(f"get  {name}")
        if not download(TATOEBA_BASE + name, archive):
            return False
    if not decompress(archive, tsv):
        return False
    print(f"saved {tsv}")
    return True


def get_opencc(out_dir):
    folder = os.path.join(out_dir, "opencc")
    os.makedirs(folder, exist_ok=True)
    ok = True
    for path in OPENCC_FILES:
        name = os.path.basename(path)
        dest = os.path.join(folder, name)
        if os.path.exists(dest):
            print(f"skip {name} (already there)")
            continue
        print(f"get  {name}")
        if not download(OPENCC_BASE + path, dest):
            ok = False
    return ok


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--cc0", action="store_true", help="get only the public-domain (CC0) sentences")
    p.add_argument("--out", default=DEFAULT_OUT, help="output folder (default: data/raw next to this folder)")
    a = p.parse_args()
    out = os.path.abspath(a.out)
    ok = get_opencc(out) and get_tatoeba(out, a.cc0)
    print("done" if ok else "download failed; re-run the same command to retry")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
