/**
 * Asks an OpenAI model to split each gold sentence using the language's SPEC.md and writes its predictions.
 * One request per sentence. Needs OPENAI_API_KEY.
 *
 *   npx tsx --env-file=.env src/run-llm.ts --model <model> --reasoning low --runs 3 --out results languages/ja/public.jsonl
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import OpenAI from 'openai'
import { zodTextFormat } from 'openai/helpers/zod'
import { z } from 'zod'
import { align, parseJsonl, type GoldItem, type Prediction, type PredictedUnit } from './benchmark'
import { getLanguage, inferLanguage } from './languages'
import { pool } from './pool'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: 'string' },
    lang: { type: 'string' },
    reasoning: { type: 'string' },
    runs: { type: 'string', default: '1' },
    concurrency: { type: 'string', default: '8' },
    out: { type: 'string', default: 'results' },
  },
})
if (!values.model) throw new Error('give --model <model>')
if (positionals.length === 0) throw new Error('give at least one gold file')

const language = values.lang ? getLanguage(values.lang) : inferLanguage(positionals)
const specUrl = new URL(`../languages/${language.code}/SPEC.md`, import.meta.url)
if (!existsSync(specUrl)) {
  throw new Error(`No SPEC.md found for language "${language.code}" at ${specUrl.pathname}`)
}

const spec = readFileSync(specUrl, 'utf8')
const instructions = `${spec}

# Your task

Split the ${language.name} sentence you are given into units by the rules above. Where a cut is allowed but not required, choose what a learner's dictionary tool would show as one word.

For each unit, in order, give:
- text: the exact characters of the sentence, unchanged. Joined in order, the units must spell the sentence. Include punctuation as its own units.
- reading: the reading as said in this sentence (empty if the language does not use readings or for punctuation).
- lemma: the dictionary form (empty for punctuation).

Then list every idiom, set phrase or grammar pattern that spans more than one unit, as the index of its first and last unit (from 0).`

const OutputSchema = z.object({
  units: z.array(z.object({ text: z.string(), reading: z.string(), lemma: z.string() })),
  phrases: z.array(z.object({ first: z.number().int(), last: z.number().int() })),
})

const client = new OpenAI()
const tokenUsage = { input: 0, output: 0 }

async function predictItem(item: GoldItem): Promise<Prediction> {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await client.responses.parse({
        model: values.model!,
        instructions,
        input: item.text,
        ...(values.reasoning
          ? { reasoning: { effort: values.reasoning as 'low' | 'medium' | 'high' } }
          : {}),
        text: { format: zodTextFormat(OutputSchema, 'units') },
      })
      tokenUsage.input += response.usage?.input_tokens ?? 0
      tokenUsage.output += response.usage?.output_tokens ?? 0

      const parsed = response.output_parsed
      if (!parsed) throw new Error('model returned no parsed output (possible refusal)')
      const predictedUnits: PredictedUnit[] = parsed.units.map(unit => ({
        text: unit.text,
        reading: unit.reading || null,
        lemma: unit.lemma || null,
      }))
      const aligned = align(item.text, predictedUnits, language)

      // Non-empty units align 1-to-1 with `aligned`, so map raw indices before resolving phrase offsets.
      const alignedIndexByRaw: (number | null)[] = []
      let alignedIndex = 0
      for (const unit of parsed.units) {
        alignedIndexByRaw.push(unit.text === '' ? null : alignedIndex++)
      }

      const phrases = aligned
        ? parsed.phrases.flatMap(phrase => {
            const firstAligned = alignedIndexByRaw[phrase.first]
            const lastAligned = alignedIndexByRaw[phrase.last]
            if (firstAligned == null || lastAligned == null || firstAligned > lastAligned) return []
            const firstUnit = aligned[firstAligned]
            const lastUnit = aligned[lastAligned]
            if (!firstUnit || !lastUnit) return []
            return [{ start: firstUnit.start, end: lastUnit.end }]
          })
        : []

      return { id: item.id, units: predictedUnits, phrases }
    } catch (error) {
      if (attempt >= 4) {
        console.error(`${item.id}: gave up after ${attempt} attempts: ${(error as Error).message}`)
        return { id: item.id, units: [], phrases: [] }
      }
      await new Promise(resolve =>
        setTimeout(resolve, 2_000 * 2 ** attempt * (0.5 + Math.random()))
      )
    }
  }
}

const goldItems = positionals.flatMap(file => parseJsonl<GoldItem>(readFileSync(file, 'utf8')))
mkdirSync(values.out, { recursive: true })

const safeModelName = values.model.replaceAll('/', '_')
const filePrefix = values.reasoning
  ? `llm-${safeModelName}-${values.reasoning}`
  : `llm-${safeModelName}`

for (let run = 1; run <= Number(values.runs); run++) {
  const predictions = await pool(goldItems, Number(values.concurrency), predictItem)
  const outFile = join(values.out, `${filePrefix}.run${run}.jsonl`)
  writeFileSync(
    outFile,
    predictions.map(prediction => JSON.stringify(prediction)).join('\n') + '\n'
  )
  console.log(`wrote ${outFile}`)
}
console.log(`tokens: ${tokenUsage.input} input, ${tokenUsage.output} output`)
