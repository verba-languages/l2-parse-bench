# L2Parse Bench

A multi-language benchmark for parsers, from a second-language (L2) learner's point of view. Each language has its own track under `languages/<code>/` with a shared, dependency-free core scorer.

Every track asks three core questions of every tool:

1. Does it split a sentence into the words a learner would look up?
2. Does it give each word the reading it has in this sentence (for languages that use readings)?
3. Does it give each word its dictionary form?

Tools that also find set phrases and grammar patterns are scored on those separately; tools that do not offer them show `not offered`.

## Setup

```bash
npm install
npm test
npm run validate
```

## Files

| File | What it is |
| --- | --- |
| `src/benchmark.ts` | Language-agnostic data format and scorer. Zero dependencies. |
| `src/languages.ts` | Language registry and path inference. |
| `src/pool.ts` | Shared concurrency pool for API runners. |
| `src/score.ts` | Scores prediction files and writes a Markdown report. |
| `src/validate.ts` | Runs structural checks on gold files, plus language dictionary checks when available. |
| `src/run-sudachi.ts` | Writes predictions for [Sudachi](https://github.com/WorksApplications/sudachi.rs) (Japanese), in split modes A, B and C. |
| `src/run-llm.ts` | Writes predictions for an OpenAI model that gets the language's `SPEC.md` as its instructions. |
| `src/run-verba.ts` | Writes predictions for the [Verba](https://verba.app) API. |
| `languages/ja/` | Japanese track: `SPEC.md`, `public.jsonl`, `config.ts`, `validate.ts`, and `LICENSE`. |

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

In `units`, `|` is a cut a tool must make, `+` is a cut it may make, and no mark means it must not cut there. A cut next to punctuation is always allowed. A phrase marked `"slot": true` is a grammar pattern that may also hold the word it attaches to. Set `"phrasesExhaustive": true` on an item when `phrases` lists every phrase in the sentence, so the scorer also reports phrase precision and F1.

## Scoring a tool

Write one JSON line per sentence:

```json
{ "id": "rules-02", "units": [{ "text": "腹", "reading": "はら", "lemma": "腹" }], "phrases": [{ "start": 0, "end": 4 }] }
```

The units must spell the sentence in order. They may leave out punctuation and spaces. `phrases` are character offsets, end exclusive. Leave `phrases` out if the tool does not find phrases. Then:

```bash
npx tsx src/score.ts --gold languages/ja/public.jsonl --out report.md results/my-tool.jsonl
```

Name the file `<tool>.run<N>.jsonl` to average several runs of one tool, and to measure whether it gives the same units every run.

### Getting a Verba API key

To benchmark [Verba](https://verba.app):

1. Create a free Verba account at [web.verba.app/register](https://web.verba.app/register). No paid subscription is required; every account includes $5 in beta API and MCP credits.
2. Open [Settings > API](https://web.verba.app/settings/api) and create a new API key. Copy it right away, because it is shown only once.
3. Export the key in your shell as `VERBA_API_KEY`:

```bash
export VERBA_API_KEY="your-key-here"
```

See the [Verba API docs](https://web.verba.app/docs/api) for full endpoint details, rate limits, and response fields.

### Running the included tools

```bash
# Sudachi (Japanese). Download a system dictionary from https://github.com/WorksApplications/SudachiDict first.
npx tsx src/run-sudachi.ts --dict system_core.dic --out results languages/ja/public.jsonl

# An OpenAI model. Needs OPENAI_API_KEY. Pass --reasoning low|medium|high for reasoning models.
npx tsx --env-file=.env src/run-llm.ts --model <model> --runs 3 --out results languages/ja/public.jsonl

# The Verba API. Needs VERBA_API_KEY. Multi-run benchmarks automatically enable --regenerate.
npx tsx src/run-verba.ts --regenerate --runs 3 --out results languages/ja/public.jsonl

npx tsx src/score.ts --gold languages/ja/public.jsonl --out report.md results/*.jsonl
```

## Adding a language

1. Create `languages/<code>/` with `SPEC.md`, `public.jsonl`, `config.ts`, and `LICENSE`.
2. Register the `LanguageConfig` in `src/languages.ts`.
3. Add an optional dictionary validator in `languages/<code>/validate.ts` and hook it into `src/validate.ts`.

## Changing the Japanese data

Run structural validation at any time:

```bash
npm run validate
npm test
```

To also cross-check readings, dictionary forms, and compounds against JMdict, download `JMdict_e.gz` from the [JMdict page](https://www.edrdg.org/jmdict/j_jmdict.html), then run:

```bash
npx tsx src/validate.ts --jmdict JMdict_e.gz languages/ja/public.jsonl
```

The validator must show 0 errors. Read each warning: it means the gold data and JMdict disagree. Keep the item only when JMdict is the one that is incomplete (names, slang, dialect), and say why in its `note`.

Scores are comparable only within one version of a language's data. Once a version is published, its data does not change; fixes go into the next version.

## License

The code is under the [MIT License](LICENSE). The data and specs under `languages/` are under [CC BY 4.0](languages/ja/LICENSE): use them for anything, including commercial work, as long as you credit this benchmark.

## Status and disclosure

Version 0.1.0, not yet published. L2Parse Bench was created and is maintained by [Verba](https://verba.app).

- The Japanese gold sentences were written for this benchmark and checked against JMdict and Sudachi's output, but a native speaker has not reviewed them yet.
- `src/run-llm.ts` passes the language's `SPEC.md` in its system prompt, while dictionary tokenizers like Sudachi run without it. Keep this difference in mind when reading scores.
