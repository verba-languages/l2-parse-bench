/**
 * Writes Sudachi's predictions for the gold files, one file per split mode (A, B, C).
 *
 *   npx tsx src/run-sudachi.ts --dict system_core.dic --out results data/*.jsonl
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { SudachiStateless, TokenizeMode } from 'sudachi-wasm333'
import { parseJsonl, toHiragana, type GoldItem, type Prediction } from './benchmark'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    dict: { type: 'string', default: 'system_core.dic' },
    out: { type: 'string', default: 'results' },
  },
})

const sudachi = new SudachiStateless()
await sudachi.initialize_node(readFile, values.dict)
const items = positionals.flatMap(f => parseJsonl<GoldItem>(readFileSync(f, 'utf8')))
const dictName = values.dict.replace(/^.*\/|\.dic$/g, '').replace(/^system_/, '')
mkdirSync(values.out, { recursive: true })

for (const [name, mode] of [
  ['A', TokenizeMode.A],
  ['B', TokenizeMode.B],
  ['C', TokenizeMode.C],
] as const) {
  const predictions: Prediction[] = items.map(item => ({
    id: item.id,
    units: sudachi.tokenize_raw(item.text, mode).map(m => ({
      text: m.surface,
      reading: toHiragana(m.reading_form),
      lemma: m.dictionary_form,
    })),
  }))
  const file = join(values.out, `sudachi-${dictName}-${name}.jsonl`)
  writeFileSync(file, predictions.map(p => JSON.stringify(p)).join('\n') + '\n')
  console.log(`wrote ${file}`)
}
