# 10k-IME

A Traditional Chinese (Zhuyin) and English input method that runs in the browser and types everything with **10 keys**: no chords, one key at a time, with word prediction. English letters sit on 7 of those keys.

## Live demo

<https://devs0323010.github.io/10k-ime/>

## Overview

This is a web-based IME: no native SDK, no app store, no build step. Open the page and start typing.

| Language | Keys | Approach |
|----------|------|----------|
| English | 10 keys: 7 letter-group keys + Fn, Space, ⌫ | One press per letter, then pick the word. Ranked by how likely each word is after the last one or two words (n-grams), with phrase suggestions |
| Traditional Chinese | The same 10 keys, relabelled at each step (Zhuyin/Bopomofo) | Consonant → vowel → coda/tone, for one word or a whole phrase, then pick. Phrases are split into words automatically; ranked by frequency, the text already typed and what you picked before |

## Webapp & UI

### Layout

The screen has a text box on top, then a **3×5 grid**: one row of 5 candidates and two rows of 5 keys. The text box takes about 36% of the screen height (26% on short landscape screens), and the grid fills the rest, so it can be used with one thumb on a phone.

**Fn → ⬒ / ◨** (last slot of the Fn bar) switches to the **side layout**: the keys on the left and the text box on the right, using the full height (about 28% of the width). The choice is remembered in the browser.

A strip at the top of the text box (at the bottom in the side layout) shows a **character and word counter** next to the **EN / 中** mark. Line breaks, list prefixes and the word still being typed are not counted, and each Chinese character counts as one word. Text never runs under the strip; it wraps at the box edge.

### Candidate bar & expanded list

Every key press updates the candidates. The first slot is the best word whose code matches the keys exactly; the others are the remaining exact matches and up to 5 longer words, sorted together. With nothing typed yet (right after a word), the list holds up to 12 next-word and phrase suggestions instead. In Chinese, the first slot is the whole typed phrase converted (see Chinese mode below). The highlighted candidate (blue outline, the first one unless you move it with the arrow keys) is what **Space** commits, and tapping any slot commits that one.

With nothing being typed (at the start, or right after a word or sentence), the bar shows 4 suggestions and the 5th slot is **❝❞ phrases**, which opens [Common phrases](#common-phrases).

While a word is being typed and there are more than 5 candidates, the 5th slot becomes **…**. It opens the full list over the keys: 4 candidates per row on all 3 rows (12 per page), with the right column used for **✕** (collapse), **▲** (previous page) and **▼** (next page).

### English mode

- **One press per letter**: the letter keys are `abcd` `efgh` `ijksz` `lmn` `opqr` `t` `uvwxy`. Press one key per letter and pick the word, like T9. While a word is being typed, the Fn corner becomes `'-` for apostrophes and hyphens.
- **Prediction**: candidates are ranked by how likely each word is after the last two words, backing off to the last word and then to word frequency when a context was rarely seen (Witten-Bell). How much a context is trusted depends on how often it was seen and how many different words followed it, so "thank" → "you" counts a lot and "the" → anything counts little. Contexts restart at the start of a sentence and after commas and similar punctuation. Without `en_ngrams.json` the older blend is used (word frequency and the previous word, weight 0.7 on the bigram).
- **Phrase prediction**: with nothing typed, the bar shows next-word guesses, and the likeliest ones are extended into short phrases while each following word is likely enough ("don't know" after "I", "you very much" after "thank"). Tapping a phrase types all of it.
- **Smart capitalization**: the first word of a sentence is capitalized, and so is the word after Mr., Mrs., Ms. and Dr. A period after one of these titles doesn't end the sentence, and the word after St., Jr., Sr. or vs. is not capitalized.
- **Caps (⇧)**: cycles lowercase → Title (next word only) → ALL CAPS. The letter keys show the current state (abcd / Abcd / ABCD).
- **Backspace**: deletes the last key of the word being typed. With nothing being typed, it deletes a whole English word before the cursor (or one character of Chinese or punctuation).

### Fn menu (both languages)

Fn opens a menu over the bar and the keys. ✕ in the same corner closes it.

```
[↶ undo] [↷ redo] [⤓ save] [⤒ load] [⬒ layout]
[✕]      [↵]      [?!]     [🌐]      [⌧ clear]
[123]    [abc…]   [⇧]      [Opt]     [Export]
```

- **↶ / ↷ undo, redo**: one step per committed word, punctuation mark or edit (up to 200). A new change clears redo.
- **⤓ save / ⤒ load**: one saved text in the browser's storage. Saving overwrites it (the key then shows "saved 13:15"); load is greyed out until something is saved. Load can be undone.
- **⬒ / ◨**: text box above the keys or beside them (see [Layout](#layout)).
- ↵ new line, **?!** punctuation, **🌐** switch language, ⌧ clear all, **123** numbers, **abc…** single letters and ⇧ caps (Chinese: **ㄅㄆㄇ…** and **ㄚㄛㄜ…** single Zhuyin).
- **Opt** and **Export** open the two menus below.

In [input mode](#input-mode-replace-and-edit-phrase), ↵ becomes **✓ submit** and ⌧ becomes **✗ cancel**.

### Opt menu

Editing and moving around without a touch screen. The menu stays open until ✕, so keys can be pressed repeatedly.

```
[✂ cut]  [⧉ copy] [⎘ paste] [⇄ replace]   [✕]
[↑]      [⇤ home] [⇥ end]   [⇥⇤ trim]     [⊕ copy line]
[↓]      [←]      [→]       [⊖ delete line] [≠ no repeats]
```

- **Cut / copy** use the text selected in the box (drag in the box to select; the selection stays while going through Fn → Opt), otherwise all the text. Cut with nothing selected copies everything and clears the box. **Paste** inserts at the cursor, replacing a selection.
- **⇄ Replace** asks *Find*, then *Replace with*, using this keyboard (see [input mode](#input-mode-replace-and-edit-phrase)), and replaces every match (plain text, case-sensitive). With text selected, Find starts with it. One undo brings the old text back.
- **↑ ↓ ← → ⇤ ⇥** move the cursor by character and line, keeping the column on ↑ ↓.
- **Trim** removes spaces at both ends of every line and turns runs of spaces into one. **Copy line** duplicates the cursor's line below it. **Delete line** removes it. **No repeats** keeps the first of each repeated line (blank lines stay).
- Line tools keep list prefixes (• / 1. 2. 3.) in place.

### Export menu

Sends the text out. Like Cut / copy, it uses the selection if there is one, otherwise all the text (without list prefixes).

```
[G Google]  [文A translate] [⌖ Maps]   [▶ YouTube]  [✕]
[↗ share]   [✉ email]       [LINE]     [⤓ save .txt] [⤒ open .txt]
[− slower]  [1× speed]      [+ faster] [123 ↔]      [🔊]
```

- **Google, Translate, Maps, YouTube** open a search in a new tab. Translate goes 中 → EN when the text is mostly Chinese, otherwise EN → 中; the key shows which.
- **↗ share** opens the system share sheet (greyed out where the browser has none, which includes most desktop browsers). **✉ email** opens a new mail with the text, **LINE** opens LINE's share page.
- **⤓ save .txt** downloads the text as `10k-ime-YYYYMMDD-HHMM.txt`. **⤒ open .txt** replaces the text with a file's contents (undo brings the old text back).
- The bottom row is [read aloud](#read-aloud):
  - **−** / **+** make reading slower or faster (0.5× to 3×). The key between them shows the current speed; tap it to go back to 1×.
  - **123** chooses which voice reads characters that belong to neither language (digits, symbols): **↔ nearest** (default) follows the closest Chinese or English character, so 我有 12 個蘋果 reads 十二 and iPhone 15 reads "fifteen"; **🌐 keyboard** follows the current input language; **中** and **EN** always use Chinese or English. A number goes to the closer side as a whole, and to the left side on a tie.
  - **🔊** reads the text. Speed and number voice are remembered in the browser.

### Common phrases

**❝❞ phrases** (5th slot of the bar when nothing is being typed) opens a list of saved phrases, separate for English and Chinese, with 16 defaults each (你好, 謝謝！, 不客氣 … / Hello!, Thank you!, You're welcome. …).

```
[+ store] [✎ edit] [⤒ import .json] [⤓ export .json] [✕]
[phrase 1] [phrase 2] [phrase 3] [phrase 4] [▲]
[phrase 5] [phrase 6] [phrase 7] [phrase 8] [▼]
```

- Tapping a phrase types it at the cursor and goes back to the keys (English phrases get spaces around them like a word). Long phrases wrap onto two lines on their key.
- **+ store** adds the current text to the list of the current language (shows "stored ✓", or "already in" for a duplicate).
- **✎ edit**: tap ✎, then a phrase (the phrases turn amber). It opens in [input mode](#input-mode-replace-and-edit-phrase); submitting saves it in place, and submitting it empty deletes it.
- **Import .json** adds the phrases from a file (duplicates are skipped); **export .json** downloads `10k-ime-phrases.json`. The format is `{"zh": [...], "en": [...]}`; a plain list is added to the current language.
- The lists are kept in the browser's localStorage (`phrases`).

### Input mode (Replace and Edit phrase)

Replace and ✎ Edit phrase ask for text typed with the same keyboard. The current text is stashed, the box turns amber with a short prompt at the top (*Find*, *Replace "…" with*, *Edit phrase*), and the answer is typed as usual. In the Fn menu, ↵ becomes **✓ submit** and ⌧ becomes **✗ cancel**. Either way the stashed text comes back, with the replacements made after a Replace. Inside input mode, undo covers only the answer, the answer doesn't start with an automatic capital, and the space English typing adds after the last word is dropped from Find / Replace.

### Numbers, date and time

**123** has the digits and `+ - . :` on multi-tap keys. Its bar has **date** and **time** keys that type the current date and time; tapping the same key again cycles the format (2026-12-09 → 2026/12/09 → Dec 9, 2026 or 2026年12月9日; 13:05 → 1:05 PM or 下午1:05).

### Bullet and numbered lists

The bar of the **?!** punctuation menu has **•** and **1.**, which toggle a list on every line ("• " or "1. ", "2. " …). Turning one on replaces the other; tapping it again removes the prefixes. New lines get a prefix automatically, numbers follow the lines when one is added or removed in the middle, and the first word after a prefix is still capitalized. ⌫ right after a prefix joins the line to the one above. The prefixes are real text, so copy, save and export keep them (Export's searches and the counter leave them out).

### Multi-tap modes

Single letters, punctuation, numbers and single Zhuyin use multi-tap with **no timer**:

- Pressing the same key again always cycles to its next character.
- Space or any other key confirms the waiting character (Space confirms without adding a space).
- ⌫ removes the waiting character, or otherwise deletes exactly one character.
- **Brackets and quotes** are not closed automatically. If a bracket is open, the bracket key offers the closing one first. The 「」 key closes an open quote first and cycles through 『』.

### Chinese mode (Zhuyin / Bopomofo)

- **Stage-based input**: the keys relabel after each press.
  1. **Consonant group**: ㄅ / ㄉ / ㄍ / ㄐㄗ / ㄓ on the bottom row, then the exact initial on the top row. ㄐㄗ, ㄑㄘ and ㄒㄙ share a key, and **Ø** means no initial.
  2. **Vowel**: ㄚ, ㄧㄚ, ㄨㄚ, ㄩ, ㄛ/ㄜ/ㄝ, ㄧㄝ, ㄨㄛ, Ø/ㄦ, **?** (Ø is the empty rime ㄭ, as in ㄓ 知; like Ø for "no initial"). **?** is the bottom-right key. The ㄩ key holds all five ㄩ finals: ㄩ alone with a tone, or its codas ㄩㄝ · ㄩㄣ · ㄩㄢ · ㄩㄥ. **?** is the consonant-only wildcard (below).

  Consonant-group and vowel keys show, on a smaller second line, the other sounds they lead to: the rest of the group (ㄅ over ㄆ·ㄇ·ㄈ) or the endings reachable from that vowel written in full (ㄛ/ㄜ/ㄝ over ㄟ·ㄡ·ㄣ·ㄥ, ㄨㄛ over ㄨㄟ·ㄨ·ㄨㄣ·ㄨㄥ). A long list splits over two small lines on narrow keys. Once a consonant is picked, the vowel and coda keys only show what the dictionary has with it: ㄛ/ㄜ/ㄝ narrows to ㄛ after ㄅㄆㄇㄈ, Ø/ㄦ to Ø after ㄓㄔㄕㄖㄗㄘㄙ, ㄧㄞ is dropped except after Ø (崖), and a vowel that leads to nothing (ㄅ + ㄩ) is greyed out.
  3. **Coda and tone**: the top row shows the codas for that vowel (for example ㄞ ㄠ ㄢ ㄤ after ㄚ) and the bottom row the five tones **ˇ ˋ ˊ ˙ ˉ**. ˉ is its own key for the first tone. A tone finishes the syllable.
- **Consonant-only input (? wildcard)**: **?** on the vowel keys ends the syllable at its consonant and goes straight back to the consonant keys, matching any vowel, coda and tone. Typing ㄅ ? ㄓ ? ㄉ ? lists every word whose syllables start with ㄅ, ㄓ, ㄉ (不知道, 標準的, 不值得, 捕捉到, 不正當 …), ranked by the same frequency and context data as normal input. Full syllables and ? syllables can be mixed (ㄅㄨˋ ㄓ ? ㄉ ? narrows to 不知道, 不值得, 不支倒地). ⌫ after a ? goes back to the vowel keys of that consonant. In the text box a ? syllable shows as ㄅ?, while a consonant group still being picked shows as ㄅ….
- **Coda fallbacks**: a vowel and coda that don't form a real final go to the closest one (for example ㄨㄚ + ㄨ → ㄨ).
- **Clean composition text**: the text box shows only readings that can occur. ㄐㄗ + ㄧ/ㄧㄞ + ˋ shows as ㄐㄧˋ.
- **Whole-phrase conversion**: several syllables can be typed before choosing. Slot 1 is the best way to split them into dictionary words (ㄨㄛˇ ㄒㄧㄤˇ ㄑㄩˋ ㄊㄞˊ ㄅㄟˇ → 我想去台北), scored on word frequency; then come words covering all the syllables, longer words, and words covering only the first syllables (我想去, 我想, 我). Picking one of those commits it and keeps the remaining syllables for the next pick. Punctuation or Fn commits whatever is left as converted.
- **Context prediction**: the end of the committed text (up to 4 Chinese characters, stopping at punctuation or English) is used to finish words: a candidate that completes a dictionary word with it is ranked by how often that word occurs compared with the committed part on its own, so after 電, 腦 (電腦) beats 惱, but after 的 a rare finish like 士 (的士) does not beat 是. While a syllable is unfinished, up to 45 candidates are offered for the expanded list.
- **Learning**: every committed word (each word of a converted phrase) and the word before it are kept in the browser's localStorage (`zh_user_v1`; nothing is sent anywhere). A word you have picked ranks with the most common words of its sound from then on, and words you often type after another one are suggested next. `zh_forget()` in read_data.js clears it.
- **Backspace**: steps back one stage at a time while composing, then deletes one character.
- **CJK punctuation**: the **?!** key (on the first Chinese stage and in Fn) has ，、。…：；！？—～《》「」『』（）.
- **Single Zhuyin**: Fn → ㄅㄆㄇ… and ㄚㄛㄜ… type individual Zhuyin and tone marks with multi-tap.

### Computer keyboard

The app can also be driven from a computer keyboard, without key combinations. Each on-screen key is a block of 4 physical keys, matched by key position (`KeyboardEvent.code`), so it works with any keyboard layout or with a system input method switched on:

```
[12qw] [34er] [56ty] [78ui] [90op]   ← top row of keys
[aszx] [dfcv] [ghbn] [jkm,] [l;./]   ← bottom row of keys
```

- **Arrow keys** move the highlight through the candidates. Going past the 4th candidate opens the expanded list, where ↑ ↓ move by rows and turn pages; moving up out of the first row closes it.
- **Space** commits the highlighted candidate.
- The arrows pick candidates while a word is being typed, while the expanded list is open, right after a word is finished (to browse next-word suggestions), and before the first word of the text or of a new line. Any other key, or tapping the text, gives the arrows back to the text cursor.
- Right after a word, a plain Space still types a space; it only takes a suggestion once the arrows have moved the highlight.
- The pressed on-screen key flashes. Holding a key does not repeat it, and Ctrl / Alt / ⌘ shortcuts are left to the browser.

### Read aloud

🔊 (in Fn → Export) picks the voice from the text, not the current mode: Chinese parts are read with a zh-TW voice and English parts with an en-US voice, in order. Pressing it again restarts the reading. It uses the browser's built-in speech voices.

### Theming

Colors are CSS custom properties with a **light** and a **dark** palette (picked by `prefers-color-scheme`). Keys are colored by what they do:

- English letter keys and Zhuyin consonant groups: light blue
- Vowels: purple · Codas: green · Tones: amber · Punctuation: teal
- Fn and ✕ (top-left corner): solid blue
- Keys that open a menu (123, ?!, abc…, …, ▼): slate
- Keys that change the text right away (⌫, ↵, ⌧, undo, cut, paste, line tools): red
- Keys that leave the text alone (⇧, ⧉, 🔊, 🌐, moves, searches): light gray
- Greyed-out keys with a dashed border can't be used right now (nothing to redo, nothing saved …)
- Input mode: the text box turns amber with an amber prompt, and ✓ submit is amber

No fonts are downloaded. Latin text uses a font already on the device where capital I and small l look different (Verdana or Tahoma, else a built-in monospace font), and a `@font-face` with `local()` draws the tone marks from an installed CJK font.

### Mobile-first

- `touch-action: manipulation` disables double-tap zoom during fast typing, and holding a key doesn't select text.
- `100dvh` and `env(safe-area-inset-bottom)` handle iOS Safari's address bar and home-indicator area.
- The phone keyboard never opens. Tap the text to move the cursor; the cursor is drawn by the page and doesn't blink.

## How it works

The app is a single-page JavaScript application served directly from the repository, with no build step.

```
runner/
  main.js          # Entry point, UI, key handling and drawing
  maps.js          # Key layouts and code tables for English and Chinese
  ranker.js        # Candidate ranking (en_rank, zh_rank)
  read_data.js     # Loads the curated JSON, binary-search lookups
```

The curated data files (`data/curated/en_keyed.json`, `data/curated/zh_keyed.json`) are committed to the repo, so the app works as soon as it is served from GitHub Pages. They already hold every word under its key code, sorted, so the browser only parses them:

- `en_keyed.json`: English word counts by key code, and bigrams (which words follow each word) for next-word prediction.
- `en_ngrams.json` (optional): which words follow each two-word context, and how often each context was seen, for longer-context and phrase prediction.
- `zh_keyed.json`: characters and words by key code, and the list of multi-character phrases for next-character prediction.
- `zh_next.json` (optional): which word follows which in the Tatoeba Chinese sentences, and the weight they get. Without it the app ranks Chinese by word counts only.

## Project structure

```
10k-ime/
├── data/
│   ├── raw/          # Downloaded corpora (not needed for the web app)
│   └── curated/      # en_keyed.json, zh_keyed.json (committed)
├── loader/           # Python: download corpora, build the curated JSON
├── optimizer/        # Python: layout search and ranking tuning
├── runner/           # JavaScript: the web app
├── stylesheets/      # CSS
├── index.html        # Entry point
├── THIRD_PARTY_NOTICES.md
└── pyproject.toml    # Project metadata (Python >= 3.12)
```

## Getting started

Serve the folder over HTTP. The app loads its JSON with ES module imports, so opening `index.html` directly (`file://`) fails.

```sh
python -m http.server
# Visit http://localhost:8000
```

Or visit the [live demo](https://devs0323010.github.io/10k-ime/).

The JSON imports use import attributes (`with { type: "json" }`), so a recent browser is needed: Chrome/Edge 123+, Safari 17.2+ or Firefox 138+.

The curated data files are committed, so the app works as-is. To rebuild them from the raw corpora (optional; the scripts use only the Python standard library):

```sh
# English
python loader/download_data.py
python loader/get_sequences.py           # -> data/curated/en_keyed.json, en_ngrams.json

# Chinese
python loader/download_chinese.py
python loader/get_chinese_sequences.py   # -> data/curated/zh_keyed.json

# Chinese word pairs (optional; the app works without zh_next.json)
python loader/download_chinese_corpus.py # Tatoeba Chinese sentences + OpenCC tables
python loader/get_chinese_corpus.py      # -> data/raw/tatoeba/cmn_tw.tsv + quality report
python loader/get_chinese_next.py --holdout
python optimizer/tune_zh_rank.py --write # picks the word-pair weight
python loader/get_chinese_next.py        # -> data/curated/zh_next.json
```

## Data pipeline

- **English**: reads the Tatoeba English sentences, counts words, bigrams and two-word contexts (trigrams; `--order 4` for three-word contexts), and writes each word under its 7-key code. A period after a title such as "Mr." is not treated as a sentence end. Rare words are dropped, rare bigrams are filtered, and a few stock names (Tom, Mary, …) are capped to keep the data small.
- **Chinese word pairs**: the Tatoeba Chinese sentences are converted to Taiwan Traditional with OpenCC's plain-text tables (Simplified ones through the s2tw chain, characters only; ones already in Traditional only get Taiwan character forms), sentences with characters the IME can't type are dropped, and the rest are split into McBopomofo words to count which word follows which. `get_chinese_corpus.py` also converts the Traditional sentences to Simplified and back to estimate the conversion accuracy, and lists the most common mistakes in `data/raw/tatoeba/cmn_tw_report.txt`.
- **Chinese**: combines McBopomofo's word frequencies with its Zhuyin readings and writes every character and word under the 10-key code of its reading (initial + final + tone, per syllable). A character with several readings keeps the full count for its usual reading, 1/10 for the second and 1/100 for others. Only Big5 characters are kept. Dictionary words never seen in the corpus are kept with a count of 0.

## Layout optimization and tuning

`optimizer/` holds Python tools (standard library only):

- `tune_zh_rank.py`: types held-out Tatoeba Chinese sentences as syllables through a Python copy of the phrase conversion and reports the share of characters, runs and first words converted right for each word-pair weight; `--write` stores the best one in `zh_next.json`.
- `tune_en_rank.py`: replays real sentences through a Python copy of `en_rank`; `--score wb` tests the n-gram ranking and phrase suggestions (`--wb`, `--phrase-min`), and `--every 10 --offset 0` with data built by `get_sequences.py --holdout` gives a fair test. It reads the same `data/curated/en_keyed.json` as the web app, for example `python optimizer/tune_en_rank.py --sentences data/raw/tatoeba/eng_sentences.tsv`.
- `optimize_layout.py` (**obsolete**): the search that picked the English letter layout, using simulated annealing and hill climbing scored by collisions between common words and keypresses per letter (KPL). It reads `data/unigrams.tsv` and `data/bigrams.tsv`, which the pipeline no longer produces and which have been removed, so it does not run as-is. It is kept as a record of how the layout was chosen.

The chosen layout and settings are already in the web app. `tune_en_rank.py` and `tune_zh_rank.py` can recheck the ranking settings if the corpora change.

Measured on held-out Tatoeba sentences (ids ending in 0, with data built from the rest):

| | Before | Now | Settings |
|---|---|---|---|
| English, keypresses per letter (`tune_en_rank.py`, 20,000 sentences) | 0.717 (bigram blend, weight 0.7) | 0.659 | `EN_WB = 0.5`, `EN_PHRASE_MIN = 0.2` in `ranker.js` |
| English, cost per letter (space 1, bar tap 2, expanded list 4) | 0.908 | 0.854 | 2.6% of words entered by tapping a phrase |
| Chinese, characters converted right (`tune_zh_rank.py`, 11,051 runs of text) | 93.2% (word counts only) | 95.0% | `lam` 0.4 in `zh_next.json` |
| Chinese, whole runs converted right | 62.9% | 71.8% | |

## License

This project is licensed under the **GNU General Public License v3.0** (GPLv3).

The data files are derived from third-party sources that keep their own licenses:

| Data | Built from | License |
|------|-----------|---------|
| `en_keyed.json` (English words & bigrams) | [Tatoeba](https://tatoeba.org) English sentences | [CC BY 2.0 FR](https://creativecommons.org/licenses/by/2.0/fr/) (the CC0 subset is [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)) |
| `zh_keyed.json` (Traditional Chinese characters & words) | [McBopomofo](https://github.com/openvanilla/McBopomofo) dictionary data | [MIT](https://opensource.org/licenses/MIT) |
| `zh_next.json` (Chinese word pairs) | [Tatoeba](https://tatoeba.org) Chinese sentences, converted with [OpenCC](https://github.com/BYVoid/OpenCC)'s tables | [CC BY 2.0 FR](https://creativecommons.org/licenses/by/2.0/fr/) (CC0 subset: CC0 1.0); tables [Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0) |

Full attribution and license text for each source is in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and must be kept with any copy of the data files.
