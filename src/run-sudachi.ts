/**
 * Writes Sudachi's predictions for Japanese gold files, one file per split mode (A, B, C).
 *
 *   npx tsx src/run-sudachi.ts --dict system_core.dic --out results languages/ja/public.jsonl
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { SudachiStateless, TokenizeMode } from 'sudachi-wasm333'
import { parseJsonl, type GoldItem, type Prediction } from './benchmark'
import { toHiragana } from '../languages/ja/config'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    dict: { type: 'string', default: 'system_core.dic' },
    out: { type: 'string', default: 'results' },
  },
})
if (positionals.length === 0) throw new Error('give at least one gold file')

const sudachi = new SudachiStateless()
await sudachi.initialize_node(readFile, values.dict)

const goldItems = positionals.flatMap(file => parseJsonl<GoldItem>(readFileSync(file, 'utf8')))
const dictName = values.dict.replace(/^.*\/|\.dic$/g, '').replace(/^system_/, '')
mkdirSync(values.out, { recursive: true })

const SPLIT_MODES = [
  ['A', TokenizeMode.A],
  ['B', TokenizeMode.B],
  ['C', TokenizeMode.C],
] as const

for (const [modeName, mode] of SPLIT_MODES) {
  const predictions: Prediction[] = goldItems.map(item => ({
    id: item.id,
    units: sudachi.tokenize_raw(item.text, mode).map(morpheme => ({
      text: morpheme.surface,
      reading: toHiragana(morpheme.reading_form),
      lemma: morpheme.dictionary_form,
    })),
  }))
  const outFile = join(values.out, `sudachi-${dictName}-${modeName}.jsonl`)
  writeFileSync(
    outFile,
    predictions.map(prediction => JSON.stringify(prediction)).join('\n') + '\n'
  )
  console.log(`wrote ${outFile}`)
}
