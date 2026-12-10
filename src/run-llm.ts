/**
 * Asks an OpenAI model to split each gold sentence by SPEC.md, with no other help, and writes its predictions.
 * One request per sentence. Needs OPENAI_API_KEY.
 *
 *   npx tsx --env-file=.env src/run-llm.ts --model gpt-6-luna --reasoning low --runs 3 --out results data/*.jsonl
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import OpenAI from 'openai'
import { zodTextFormat } from 'openai/helpers/zod'
import { z } from 'zod'
import { parseJsonl, type GoldItem, type Prediction } from './benchmark'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: 'string', default: 'gpt-6-luna' },
    reasoning: { type: 'string', default: 'low' },
    runs: { type: 'string', default: '1' },
    concurrency: { type: 'string', default: '8' },
    out: { type: 'string', default: 'results' },
  },
})

const spec = readFileSync(new URL('../SPEC.md', import.meta.url), 'utf8')
const instructions = `${spec}

# Your task

Split the Japanese sentence you are given into units by the rules above. Where a cut is allowed but not required, choose what a learner's dictionary tool would show as one word.

For each unit, in order, give:
- text: the exact characters of the sentence, unchanged. Joined in order, the units must spell the sentence. Include punctuation as its own units.
- reading: the reading in hiragana, as said in this sentence. Empty for punctuation.
- lemma: the dictionary form, as JMdict lists it. Empty for punctuation.

Then list every idiom, set phrase or grammar pattern that spans more than one unit, as the index of its first and last unit (from 0).`

const Output = z.object({
  units: z.array(z.object({ text: z.string(), reading: z.string(), lemma: z.string() })),
  phrases: z.array(z.object({ first: z.number().int(), last: z.number().int() })),
})

const client = new OpenAI()
const usage = { input: 0, output: 0 }

async function predict(item: GoldItem): Promise<Prediction> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await client.responses.parse({
        model: values.model,
        instructions,
        input: item.text,
        reasoning: { effort: values.reasoning as 'low' | 'medium' | 'high' },
        text: { format: zodTextFormat(Output, 'units') },
      })
      usage.input += res.usage?.input_tokens ?? 0
      usage.output += res.usage?.output_tokens ?? 0
      const out = res.output_parsed!
      const starts: number[] = []
      let at = 0
      for (const u of out.units) {
        const found = item.text.indexOf(u.text, at)
        starts.push(found)
        if (found >= 0) at = found + u.text.length
      }
      return {
        id: item.id,
        units: out.units.map(u => ({
          text: u.text,
          reading: u.reading || null,
          lemma: u.lemma || null,
        })),
        phrases: out.phrases.flatMap(p => {
          const first = out.units[p.first]
          const last = out.units[p.last]
          if (!first || !last || starts[p.first]! < 0 || starts[p.last]! < 0) return []
          return [{ start: starts[p.first]!, end: starts[p.last]! + last.text.length }]
        }),
      }
    } catch (error) {
      if (attempt >= 4) {
        console.error(`${item.id}: gave up after ${attempt} attempts: ${(error as Error).message}`)
        return { id: item.id, units: [], phrases: [] }
      }
      await new Promise(r => setTimeout(r, 2_000 * 2 ** attempt * (0.5 + Math.random())))
    }
  }
}

async function pool<T, R>(items: T[], size: number, f: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await f(items[i]!)
      }
    })
  )
  return out
}

const items = positionals.flatMap(f => parseJsonl<GoldItem>(readFileSync(f, 'utf8')))
mkdirSync(values.out, { recursive: true })
for (let run = 1; run <= Number(values.runs); run++) {
  const predictions = await pool(items, Number(values.concurrency), predict)
  const file = join(values.out, `llm-${values.model}-${values.reasoning}.run${run}.jsonl`)
  writeFileSync(file, predictions.map(p => JSON.stringify(p)).join('\n') + '\n')
  console.log(`wrote ${file}`)
}
console.log(`tokens: ${usage.input} input, ${usage.output} output`)
