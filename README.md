# Playing with Letters

Fun tools to analyze English dictionary words.

An optimal Wordle word finder, plus several additional word-analysis features using a dataset of **61,336 English words**.

---

## 🔤 Wordle Optimizer
Type in **your own** starting word (or 2–3 word opening) and get a report card:
- **Information in bits** and a letter grade against the best opener we found
- **Answers left** on average and in the worst case, and the exact **rank among all 12,972 allowed guesses**
- Chance each tile comes back green or yellow, and the most likely outcomes, with the answers in each group
- **Simulate all 2,315 games** with an entropy-maximizing solver to get average guesses and a guess distribution
- A scoreboard that keeps your words for comparison, plus shareable links (`wordle-new.html?w=slate,crony`)

Leaderboards rank the best single words, pairs and triples by information. The math runs in a Web Worker
([wordle-worker.js](wordle-worker.js)) that compares every guess with every answer, about 30 million comparisons, in a few seconds.

---

## 🔢 Letter Count Analysis
Discover how many words exist for each letter length. View interactive visualizations and export the underlying data.

---

## 📏 Words by Length
Browse all words organized by length. Search, filter, and explore the complete list with advanced filtering options.

---

## 🔗 Common Prefixes
Explore shared word beginnings for all 3+ letter words. Uses an optimized algorithm for instant results and pattern discovery.

