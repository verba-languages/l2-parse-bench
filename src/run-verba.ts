/**
 * Sends the gold sentences through the Verba API (POST /api/v1/analyses) and writes its predictions, with word
 * patterns as phrases. Needs VERBA_API_KEY.
 *
 *   VERBA_API_KEY=... npx tsx src/run-verba.ts --base-url http://localhost:5173 --regenerate --runs 3 --out results data/*.jsonl
 *
 * Requests: one POST per 20 sentences, then one GET every 5 seconds per job until it finishes. The API runs at most 3
 * jobs per user at once, so --concurrency above 3 only adds refused requests.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { parseJsonl, type GoldItem, type Prediction, type PredictedUnit } from './benchmark'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    'base-url': { type: 'string' },
    regenerate: { type: 'boolean', default: false },
    runs: { type: 'string', default: '1' },
    concurrency: { type: 'string', default: '3' },
    name: { type: 'string', default: 'verba' },
    out: { type: 'string', default: 'results' },
  },
})
const key = process.env.VERBA_API_KEY
if (!key) throw new Error('set VERBA_API_KEY')
if (!values['base-url']) throw new Error('give --base-url, the address of the Verba app')
const url = `${values['base-url']}/api/v1/analyses`
const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }
const BATCH = 20

type ApiWord = {
  type: 'word'
  text: string
  reading: string | null
  dictionary_form: string | null
}
type ApiChunk = {
  type: 'word_pattern'
  text: string
  char_start: number
  char_end: number
  segments: (ApiWord | ApiChunk)[]
}
type ApiSegment = ApiWord | ApiChunk | { type: 'punctuation'; text: string }
type ApiSentence = { text: string; sentence_segments: ApiSegment[] }

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

async function analyze(text: string): Promise<ApiSentence[]> {
  let body: { id: string; status: string; sentences: ApiSentence[] | null; error: unknown }
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        text,
        include: ['word_patterns', 'punctuation'],
        priority: 'high',
        regenerate: values.regenerate,
      }),
    })
    body = await res.json()
    if (res.ok) break
    if (res.status !== 429 || attempt >= 10)
      throw new Error(`POST returned ${res.status}: ${JSON.stringify(body.error)}`)
    await sleep(5_000 * attempt)
  }
  while (body.status === 'processing') {
    await sleep(5_000)
    const res = await fetch(`${url}/${body.id}`, { headers })
    if (res.ok) body = await res.json()
    else if (res.status !== 429) throw new Error(`GET returned ${res.status}`)
  }
  if (body.status !== 'completed')
    console.error(`job ${body.id} finished as ${body.status}: ${JSON.stringify(body.error)}`)
  return body.sentences ?? []
}

/** The API splits text into its own sentences. This walks them in order and gives each gold item the ones that spell it. */
function toPredictions(items: GoldItem[], sentences: ApiSentence[]): Prediction[] {
  let next = 0
  return items.map(item => {
    const units: PredictedUnit[] = []
    const phrases: Prediction['phrases'] = []
    const flat = item.text.replace(/\s/g, '')
    let spelled = ''
    let at = 0
    while (next < sentences.length && spelled.length < flat.length) {
      const s = sentences[next++]!
      const offset = Math.max(0, item.text.indexOf(s.text, at))
      at = offset + s.text.length
      spelled += s.text.replace(/\s/g, '')
      const walk = (segs: ApiSegment[]) => {
        for (const seg of segs) {
          if (seg.type === 'word_pattern') {
            const start =
              item.text.slice(offset + seg.char_start, offset + seg.char_end) === seg.text
                ? offset + seg.char_start
                : item.text.indexOf(seg.text, offset)
            if (start >= 0) phrases.push({ start, end: start + seg.text.length })
            walk(seg.segments)
          } else if (seg.type === 'word') {
            units.push({ text: seg.text, reading: seg.reading, lemma: seg.dictionary_form })
          } else {
            units.push({ text: seg.text })
          }
        }
      }
      walk(s.sentence_segments)
    }
    if (spelled !== flat) console.error(`${item.id}: API sentences spell "${spelled}"`)
    return { id: item.id, units, phrases }
  })
}

const items = positionals.flatMap(f => parseJsonl<GoldItem>(readFileSync(f, 'utf8')))
const batches = Array.from({ length: Math.ceil(items.length / BATCH) }, (_, i) =>
  items.slice(i * BATCH, (i + 1) * BATCH)
)
mkdirSync(values.out, { recursive: true })

for (let run = 1; run <= Number(values.runs); run++) {
  const results: Prediction[][] = new Array(batches.length)
  let nextBatch = 0
  await Promise.all(
    Array.from({ length: Number(values.concurrency) }, async () => {
      while (nextBatch < batches.length) {
        const i = nextBatch++
        const batch = batches[i]!
        results[i] = toPredictions(batch, await analyze(batch.map(b => b.text).join('\n')))
        console.log(`run ${run}: batch ${i + 1}/${batches.length} done`)
      }
    })
  )
  const file = join(values.out, `${values.name}.run${run}.jsonl`)
  writeFileSync(
    file,
    results
      .flat()
      .map(p => JSON.stringify(p))
      .join('\n') + '\n'
  )
  console.log(`wrote ${file}`)
}
