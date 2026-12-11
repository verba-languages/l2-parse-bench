/**
 * Scores prediction files against gold files and writes a Markdown report.
 *
 *   npx tsx src/score.ts --gold languages/ja/public.jsonl --out report.md results/*.jsonl
 *
 * Name files `<tool>.jsonl` or `<tool>.run<N>.jsonl`. Runs of one tool are averaged.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { parseArgs } from 'node:util'
import {
  markCuts,
  parseJsonl,
  scoreItem,
  type GoldItem,
  type ItemScore,
  type Prediction,
} from './benchmark'
import { getLanguage, inferLanguage } from './languages'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    gold: { type: 'string', multiple: true },
    lang: { type: 'string' },
    out: { type: 'string' },
    title: { type: 'string' },
  },
})
if (!values.gold?.length || positionals.length === 0) {
  throw new Error('need --gold <file> and prediction files')
}

const language = values.lang ? getLanguage(values.lang) : inferLanguage(values.gold)
const goldItems = values.gold.flatMap(file => parseJsonl<GoldItem>(readFileSync(file, 'utf8')))
const hasExhaustivePhrases = goldItems.some(item => item.phrasesExhaustive === true)

const runsByTool = new Map<string, ItemScore[][]>()
for (const file of positionals) {
  const toolName = basename(file).replace(/(\.run\d+)?\.jsonl$/, '')
  const predictionsById = new Map(
    parseJsonl<Prediction>(readFileSync(file, 'utf8')).map(prediction => [prediction.id, prediction])
  )
  const toolRuns = runsByTool.get(toolName) ?? []
  toolRuns.push(goldItems.map(item => scoreItem(item, predictionsById.get(item.id), language)))
  runsByTool.set(toolName, toolRuns)
}

const formatPercent = (passed: number, total: number) =>
  total === 0 ? 'n/a' : `${((100 * passed) / total).toFixed(1)}%`

const average = (numbers: number[]) =>
  numbers.reduce((sum, value) => sum + value, 0) / numbers.length

const hasExactUnits = (score: ItemScore) =>
  score.aligned && score.merged.length === 0 && score.split.length === 0

function countChecks(run: ItemScore[], kind: 'readings' | 'lemmas') {
  const checks = run.flatMap(score => score[kind])
  return { pass: checks.filter(check => check.pass).length, total: checks.length }
}

/**
 * Counts phrase recall against every gold phrase in the dataset, so omitting `phrases`
 * on hard sentences counts as missed instead of shrinking the denominator.
 */
function countPhraseChecks(run: ItemScore[]) {
  let pass = 0
  let total = 0
  for (let index = 0; index < goldItems.length; index++) {
    const goldCount = goldItems[index]!.phrases?.length ?? 0
    total += goldCount
    const scored = run[index]!.phrases
    if (scored) pass += scored.filter(check => check.pass).length
  }
  return { pass, total }
}

function averagePercent(
  runs: ItemScore[][],
  measure: (run: ItemScore[]) => { pass: number; total: number }
): string {
  const counts = runs.map(measure)
  const total = counts.reduce((sum, count) => sum + count.total, 0)
  const passed = counts.reduce((sum, count) => sum + count.pass, 0)
  return total === 0 ? 'n/a' : formatPercent(passed, total)
}

function computeExhaustivePhraseMetrics(runs: ItemScore[][]): { precision: string; f1: string } {
  let matched = 0
  let predicted = 0
  let goldTotal = 0

  for (const run of runs) {
    for (let index = 0; index < goldItems.length; index++) {
      const item = goldItems[index]!
      if (item.phrasesExhaustive !== true) continue
      goldTotal += item.phrases?.length ?? 0
      const stats = run[index]!.phraseStats
      if (!stats) continue
      matched += stats.matched
      predicted += stats.predicted
    }
  }

  const precision = predicted === 0 ? null : matched / predicted
  const recall = goldTotal === 0 ? null : matched / goldTotal
  const f1 =
    precision !== null && recall !== null && precision + recall > 0
      ? (2 * precision * recall) / (precision + recall)
      : null

  return {
    precision: precision === null ? 'n/a' : `${(100 * precision).toFixed(1)}%`,
    f1: f1 === null ? 'n/a' : `${(100 * f1).toFixed(1)}%`,
  }
}

function buildSummaryRow(toolName: string, runs: ItemScore[][]): string {
  const offersPhrases = runs.some(run => run.some(score => score.phrases !== null))
  const stability =
    runs.length < 2
      ? 'n/a'
      : formatPercent(
          goldItems.filter((_, index) =>
            runs.every(run => run[index]!.aligned && run[index]!.got === runs[0]![index]!.got)
          ).length,
          goldItems.length
        )

  const phrasesPerSentence = offersPhrases
    ? average(
        runs.map(
          run =>
            run.reduce((sum, score) => sum + (score.phraseStats?.predicted ?? 0), 0) /
            Math.max(1, run.length)
        )
      ).toFixed(2)
    : 'not offered'

  const phraseMetrics = offersPhrases
    ? computeExhaustivePhraseMetrics(runs)
    : { precision: 'not offered', f1: 'not offered' }

  const columns = [
    toolName,
    String(runs.length),
    averagePercent(runs, run => ({ pass: run.filter(hasExactUnits).length, total: run.length })),
    average(
      runs.map(run =>
        run.reduce((sum, score) => sum + (score.aligned ? score.merged.length : 0), 0)
      )
    ).toFixed(1),
    average(
      runs.map(run => run.reduce((sum, score) => sum + score.split.length, 0))
    ).toFixed(1),
    average(runs.map(run => run.filter(score => !score.aligned).length)).toFixed(1),
    averagePercent(runs, run => countChecks(run, 'readings')),
    averagePercent(runs, run => countChecks(run, 'lemmas')),
    offersPhrases ? averagePercent(runs, countPhraseChecks) : 'not offered',
    phrasesPerSentence,
    ...(hasExhaustivePhrases ? [phraseMetrics.precision, phraseMetrics.f1] : []),
    stability,
  ]
  return `| ${columns.join(' | ')} |`
}

const escapeCell = (text: string) => text.replaceAll('|', '\\|').replace(/\r?\n/g, ' ')

const defaultTitle =
  language.code === 'default' ? 'L2Parse Bench' : `L2Parse Bench (${language.name})`

const toolNames = [...runsByTool.keys()]
const headers = [
  'Tool',
  'Runs',
  'Units all right',
  'Words merged',
  'Words split',
  'Unreadable output',
  'Readings',
  'Dictionary forms',
  'Phrase recall',
  'Phrases / sentence',
  ...(hasExhaustivePhrases ? ['Phrase precision', 'Phrase F1'] : []),
  'Same units every run',
]

const lines: string[] = [
  `# ${values.title ?? defaultTitle}`,
  '',
  `${goldItems.length} sentences (${language.name}). Each number is the mean over a tool's runs.`,
  '',
  `| ${headers.join(' | ')} |`,
  `|${headers.map(() => '---').join('|')}|`,
  ...toolNames.map(toolName => buildSummaryRow(toolName, runsByTool.get(toolName)!)),
]

const tags = [...new Set(goldItems.flatMap(item => item.tags))].sort()
lines.push(
  '',
  '## Units all right, by tag',
  '',
  `| Tag | Sentences | ${toolNames.join(' | ')} |`,
  `|---|---|${toolNames.map(() => '---').join('|')}|`
)
for (const tag of tags) {
  const sentenceIndices = goldItems.flatMap((item, index) => (item.tags.includes(tag) ? [index] : []))
  const cells = toolNames.map(toolName =>
    averagePercent(runsByTool.get(toolName)!, run => ({
      pass: sentenceIndices.filter(index => hasExactUnits(run[index]!)).length,
      total: sentenceIndices.length,
    }))
  )
  lines.push(`| ${tag} | ${sentenceIndices.length} | ${cells.join(' | ')} |`)
}

lines.push('', '## Failures in the first run', '')
for (const toolName of toolNames) {
  const firstRun = runsByTool.get(toolName)![0]!
  lines.push(`### ${toolName}`, '', '| Id | Problem | Tool output |', '|---|---|---|')
  firstRun.forEach((score, index) => {
    const item = goldItems[index]!
    const problems = [
      !score.aligned ? 'output does not match the text' : '',
      score.aligned && score.merged.length ? `merged at ${markCuts(item.text, score.merged)}` : '',
      score.split.length ? `split at ${markCuts(item.text, score.split)}` : '',
      ...score.readings.filter(check => !check.pass).map(check => `reading of ${check.span}: ${check.got}`),
      ...score.lemmas
        .filter(check => !check.pass)
        .map(check => `dictionary form of ${check.span}: ${check.got}`),
      ...(score.phrases ?? []).filter(check => !check.pass).map(check => `phrase ${check.span} not found`),
      score.phraseStats?.invalid ? `${score.phraseStats.invalid} invalid phrase offset(s)` : '',
    ].filter(Boolean)
    if (problems.length > 0) {
      lines.push(`| ${score.id} | ${escapeCell(problems.join('; '))} | ${escapeCell(score.got)} |`)
    }
  })
  lines.push('')
}

const report = lines.join('\n')
if (values.out) writeFileSync(values.out, report)
console.log(values.out ? report.split('\n## Failures')[0] : report)
