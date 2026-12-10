/**
 * Scores prediction files against the gold files and writes a Markdown report.
 *
 *   npx tsx src/score.ts --gold data/public.jsonl --out report.md results/*.jsonl
 *
 * A prediction file is named `<tool>.jsonl`, or `<tool>.run<N>.jsonl` when a tool was run more than once. Runs of
 * one tool are averaged.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { parseArgs } from 'node:util'
import { parseJsonl, scoreItem, type GoldItem, type ItemScore, type Prediction } from './benchmark'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    gold: { type: 'string', multiple: true },
    out: { type: 'string' },
    title: { type: 'string' },
  },
})
if (!values.gold?.length || positionals.length === 0)
  throw new Error('need --gold <file> and prediction files')

const gold = values.gold.flatMap(f => parseJsonl<GoldItem>(readFileSync(f, 'utf8')))

const runsByTool = new Map<string, ItemScore[][]>()
for (const file of positionals) {
  const tool = basename(file).replace(/(\.run\d+)?\.jsonl$/, '')
  const predictions = new Map(
    parseJsonl<Prediction>(readFileSync(file, 'utf8')).map(p => [p.id, p])
  )
  const runs = runsByTool.get(tool) ?? []
  runs.push(gold.map(item => scoreItem(item, predictions.get(item.id))))
  runsByTool.set(tool, runs)
}

const pct = (n: number, d: number) => (d === 0 ? 'n/a' : `${((100 * n) / d).toFixed(1)}%`)
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
const unitsRight = (s: ItemScore) => s.aligned && s.merged.length === 0 && s.split.length === 0
const checks = (run: ItemScore[], kind: 'readings' | 'lemmas' | 'phrases') => {
  const all = run.flatMap(s => s[kind] ?? [])
  return { pass: all.filter(c => c.pass).length, total: all.length }
}
const meanPct = (runs: ItemScore[][], f: (run: ItemScore[]) => { pass: number; total: number }) => {
  const r = runs.map(f)
  return r[0]!.total === 0 ? 'n/a' : pct(mean(r.map(x => x.pass)), r[0]!.total)
}

const tools = [...runsByTool.keys()]
const lines: string[] = [
  `# ${values.title ?? 'Japanese learner parsing benchmark'}`,
  '',
  `${gold.length} sentences. Each number is the mean over a tool's runs.`,
  '',
  '| Tool | Runs | Units all right | Words merged | Words split | Unreadable output | Readings | Dictionary forms | Phrases found | Same units every run |',
  '|---|---|---|---|---|---|---|---|---|---|',
]
for (const tool of tools) {
  const runs = runsByTool.get(tool)!
  const phrasesScored = runs[0]!.some(s => s.phrases !== null)
  const stable =
    runs.length < 2
      ? 'n/a'
      : pct(
          gold.filter((_, i) => runs.every(r => r[i]!.got === runs[0]![i]!.got)).length,
          gold.length
        )
  lines.push(
    `| ${tool} | ${runs.length} | ${meanPct(runs, r => ({ pass: r.filter(unitsRight).length, total: r.length }))} | ${mean(
      runs.map(r => r.reduce((a, s) => a + (s.aligned ? s.merged.length : 0), 0))
    ).toFixed(
      1
    )} | ${mean(runs.map(r => r.reduce((a, s) => a + s.split.length, 0))).toFixed(1)} | ${mean(
      runs.map(r => r.filter(s => !s.aligned).length)
    ).toFixed(
      1
    )} | ${meanPct(runs, r => checks(r, 'readings'))} | ${meanPct(runs, r => checks(r, 'lemmas'))} | ${
      phrasesScored ? meanPct(runs, r => checks(r, 'phrases')) : 'not offered'
    } | ${stable} |`
  )
}

const tags = [...new Set(gold.flatMap(g => g.tags))].sort()
lines.push(
  '',
  '## Units all right, by tag',
  '',
  `| Tag | Sentences | ${tools.join(' | ')} |`,
  `|---|---|${tools.map(() => '---').join('|')}|`
)
for (const tag of tags) {
  const idx = gold.flatMap((g, i) => (g.tags.includes(tag) ? [i] : []))
  const cells = tools.map(tool =>
    meanPct(runsByTool.get(tool)!, r => ({
      pass: idx.filter(i => unitsRight(r[i]!)).length,
      total: idx.length,
    }))
  )
  lines.push(`| ${tag} | ${idx.length} | ${cells.join(' | ')} |`)
}

const cell = (s: string) => s.replaceAll('|', '\\|')
const mark = (text: string, cuts: number[]) =>
  [...text].map((ch, i) => (cuts.includes(i) ? `⟨${ch}` : ch)).join('')
lines.push('', '## Failures in the first run', '')
for (const tool of tools) {
  const run = runsByTool.get(tool)![0]!
  lines.push(`### ${tool}`, '', '| Id | Problem | Tool output |', '|---|---|---|')
  run.forEach((s, i) => {
    const item = gold[i]!
    const problems = [
      !s.aligned ? 'output does not match the text' : '',
      s.aligned && s.merged.length ? `merged at ${mark(item.text, s.merged)}` : '',
      s.split.length ? `split at ${mark(item.text, s.split)}` : '',
      ...s.readings.filter(c => !c.pass).map(c => `reading of ${c.span}: ${c.got}`),
      ...s.lemmas.filter(c => !c.pass).map(c => `dictionary form of ${c.span}: ${c.got}`),
      ...(s.phrases ?? []).filter(c => !c.pass).map(c => `phrase ${c.span} not found`),
    ].filter(Boolean)
    if (problems.length) lines.push(`| ${s.id} | ${cell(problems.join('; '))} | ${cell(s.got)} |`)
  })
  lines.push('')
}

const report = lines.join('\n')
if (values.out) writeFileSync(values.out, report)
console.log(values.out ? report.split('\n## Failures')[0] : report)
