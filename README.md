# Japanese learner parsing benchmark

A benchmark for Japanese parsers, from a language learner's point of view. It asks three questions of every tool:

1. Does it split a sentence into the words a learner would look up?
2. Does it give each word the reading it has in this sentence?
3. Does it give each word its dictionary form?

Tools that find set phrases and grammar patterns are also scored on those.

The rules for what counts as one word are in [SPEC.md](SPEC.md). They are based on [JMdict](https://www.edrdg.org/jmdict/j_jmdict.html), so the benchmark does not favor one tokenizer's conventions: where two splits are both reasonable, both pass.

## Setup

```bash
npm install
npm test
```

## Files

| File | What it is |
| --- | --- |
| `SPEC.md` | The rules for units, readings, dictionary forms and phrases. |
| `data/public.jsonl` | The sentences and their gold answers. |
| `src/benchmark.ts` | The data format and the scorer. It has no dependencies. |
| `src/score.ts` | Scores prediction files and writes a Markdown report. |
| `src/validate.ts` | Checks the gold data, and compares readings and words with JMdict. |
| `src/run-sudachi.ts` | Writes predictions for [Sudachi](https://github.com/WorksApplications/sudachi.rs), in split modes A, B and C. |
| `src/run-llm.ts` | Writes predictions for an OpenAI model that gets SPEC.md as its only instructions. |
| `src/run-verba.ts` | Writes predictions for the Verba API. |

## The data format

One JSON object per line:

```json
{
  "id": "rules-02",
  "text": "腹が立つけど、仕方ないっすね。",
  "units": "腹+が|立つ+けど、仕方+ない+っす+ね。",
  "readings": [{ "span": "腹", "reading": "はら" }],
  "lemmas": [{ "span": "立つ", "lemma": ["立つ", "たつ"] }],
  "phrases": [{ "span": "腹が立つ" }],
  "tags": ["set-phrases"],
  "source": "verba"
}
```

In `units`, `|` is a cut a tool must make, `+` is a cut it may make, and no mark means it must not cut there. A cut next to punctuation is always allowed. A phrase marked `"slot": true` is a grammar pattern that may also hold the word it attaches to.

## Scoring a tool

Write one JSON line per sentence:

```json
{ "id": "rules-02", "units": [{ "text": "腹", "reading": "はら", "lemma": "腹" }], "phrases": [{ "start": 0, "end": 4 }] }
```

The units must spell the sentence in order. They may leave out punctuation and spaces. `phrases` are character offsets, end exclusive. Leave `phrases` out if the tool does not find phrases. Then:

```bash
npx tsx src/score.ts --gold data/public.jsonl --out report.md results/my-tool.jsonl
```

Name the file `<tool>.run<N>.jsonl` to average several runs of one tool, and to measure whether it gives the same units every run.

### The included tools

```bash
# Sudachi. Download a system dictionary from https://github.com/WorksApplications/SudachiDict first.
npx tsx src/run-sudachi.ts --dict system_core.dic --out results data/public.jsonl

# An OpenAI model. Needs OPENAI_API_KEY.
npx tsx --env-file=.env src/run-llm.ts --model <model> --reasoning low --runs 3 --out results data/public.jsonl

# The Verba API. Needs VERBA_API_KEY.
npx tsx src/run-verba.ts --base-url <app address> --runs 3 --out results data/public.jsonl

npx tsx src/score.ts --gold data/public.jsonl --out report.md results/*.jsonl
```

## Changing the data

Download `JMdict_e.gz` from the [JMdict page](https://www.edrdg.org/jmdict/j_jmdict.html), then:

```bash
npx tsx src/validate.ts --jmdict JMdict_e.gz data/public.jsonl
npm test
```

The validator must show 0 errors. Read each warning: it means the gold data and JMdict disagree. Keep the item only when JMdict is the one that is incomplete (names, slang, dialect), and say why in its `note`.

Scores are comparable only within one version of the data. Once a version is published, its data does not change; fixes go into the next version.

## License

The code is under the [MIT License](LICENSE). The data in `data/` and the rules in `SPEC.md` are under [CC BY 4.0](data/LICENSE): use them for anything, including commercial work, as long as you credit this benchmark.

## Status

Version 0.1.0, not yet published. The sentences were written for this benchmark. The gold answers were checked against JMdict and against Sudachi's output, but a native speaker has not reviewed them yet.
