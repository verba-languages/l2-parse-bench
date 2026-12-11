/**
 * Sends gold sentences through the Verba API (POST /api/v1/analyses) and writes its predictions,
 * with word patterns as phrases. Needs VERBA_API_KEY.
 *
 *   VERBA_API_KEY=... npx tsx src/run-verba.ts --regenerate --runs 3 --out results languages/ja/public.jsonl
 *
 * The API runs at most 3 jobs per user at once, so --concurrency above 3 only adds 429 retries.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { parseJsonl, type GoldItem, type Prediction, type PredictedUnit } from './benchmark'
import { pool } from './pool'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    'base-url': { type: 'string', default: 'https://web.verba.app' },
    regenerate: { type: 'boolean', default: false },
    runs: { type: 'string', default: '1' },
    concurrency: { type: 'string', default: '3' },
    name: { type: 'string', default: 'verba' },
    out: { type: 'string', default: 'results' },
  },
})

const apiKey = process.env.VERBA_API_KEY
if (!apiKey) throw new Error('set VERBA_API_KEY')
if (positionals.length === 0) throw new Error('give at least one gold file')

const runCount = Number(values.runs)
// Force fresh analyses on multi-run benchmarks so runs 2+ do not return cached outputs from run 1.
const shouldRegenerate = values.regenerate || runCount > 1
if (!values.regenerate && runCount > 1) {
  console.log('note: --runs > 1 detected; enabling regenerate so each run is analyzed fresh')
}

const analysesUrl = `${values['base-url'].replace(/\/$/, '')}/api/v1/analyses`
const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }
const BATCH_SIZE = 20
const POLL_INTERVAL_MS = 5_000
const MAX_POLL_ATTEMPTS = 120
const MAX_LOOKAHEAD_SENTENCES = 3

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

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function readJsonSafe(response: Response): Promise<unknown> {
  const rawText = await response.text()
  try {
    return JSON.parse(rawText)
  } catch {
    return { error: rawText.slice(0, 200) }
  }
}

async function analyzeBatch(text: string): Promise<ApiSentence[]> {
  let body: { id: string; status: string; sentences: ApiSentence[] | null; error: unknown }
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(analysesUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        text,
        include: ['word_patterns', 'punctuation'],
        priority: 'high',
        regenerate: shouldRegenerate,
      }),
    })
    body = (await readJsonSafe(response)) as typeof body
    if (response.ok) break
    const retryable = response.status === 429 || response.status >= 500
    if (!retryable || attempt >= 10) {
      throw new Error(`POST returned ${response.status}: ${JSON.stringify(body.error)}`)
    }
    await sleep(POLL_INTERVAL_MS * attempt)
  }

  for (let pollCount = 0; body.status === 'processing'; pollCount++) {
    if (pollCount >= MAX_POLL_ATTEMPTS) {
      throw new Error(`job ${body.id} timed out after ${MAX_POLL_ATTEMPTS} polls`)
    }
    await sleep(POLL_INTERVAL_MS)
    const response = await fetch(`${analysesUrl}/${body.id}`, { headers })
    if (response.ok) {
      body = (await readJsonSafe(response)) as typeof body
    } else if (response.status !== 429 && response.status < 500) {
      throw new Error(`GET returned ${response.status}`)
    }
  }

  if (body.status !== 'completed') {
    console.error(`job ${body.id} finished as ${body.status}: ${JSON.stringify(body.error)}`)
  }
  return body.sentences ?? []
}

/**
 * Maps Verba's sentence-split output back onto each gold item. Matches sentence prefixes so one
 * missing or altered sentence does not shift every later item in the batch out of alignment.
 */
function mapSentencesToPredictions(items: GoldItem[], sentences: ApiSentence[]): Prediction[] {
  const compactSentences = sentences.map(sentence => sentence.text.replace(/\s/g, ''))
  let sentenceCursor = 0

  return items.map(item => {
    const units: PredictedUnit[] = []
    const phrases: Prediction['phrases'] = []
    const compactGold = item.text.replace(/\s/g, '')

    const maxSearchIndex = Math.min(sentences.length, sentenceCursor + MAX_LOOKAHEAD_SENTENCES + 1)
    let startIndex = -1
    for (let index = sentenceCursor; index < maxSearchIndex; index++) {
      const compactSentence = compactSentences[index]!
      if (compactSentence.length > 0 && compactGold.startsWith(compactSentence)) {
        startIndex = index
        break
      }
    }
    if (startIndex < 0) {
      console.error(`${item.id}: no matching API sentence found`)
      return { id: item.id, units, phrases }
    }

    sentenceCursor = startIndex
    let spelled = ''
    let textCursor = 0

    while (sentenceCursor < sentences.length && spelled.length < compactGold.length) {
      const nextCompact = compactSentences[sentenceCursor]!
      if (!compactGold.startsWith(spelled + nextCompact)) break

      const sentence = sentences[sentenceCursor++]!
      const sentenceOffset = Math.max(textCursor, item.text.indexOf(sentence.text, textCursor))
      textCursor = sentenceOffset + sentence.text.length
      spelled += nextCompact

      let segmentCursor = sentenceOffset
      const collectSegments = (segments: ApiSegment[]) => {
        for (const segment of segments) {
          if (segment.type === 'word_pattern') {
            const directStart = sentenceOffset + segment.char_start
            const start =
              item.text.slice(directStart, sentenceOffset + segment.char_end) === segment.text
                ? directStart
                : item.text.indexOf(segment.text, segmentCursor)
            if (start >= 0) phrases.push({ start, end: start + segment.text.length })
            collectSegments(segment.segments)
          } else {
            const found = item.text.indexOf(segment.text, segmentCursor)
            if (found >= 0) segmentCursor = found + segment.text.length
            if (segment.type === 'word') {
              units.push({
                text: segment.text,
                reading: segment.reading,
                lemma: segment.dictionary_form,
              })
            } else {
              units.push({ text: segment.text })
            }
          }
        }
      }
      collectSegments(sentence.sentence_segments)
    }

    if (spelled !== compactGold) console.error(`${item.id}: API sentences spell "${spelled}"`)
    return { id: item.id, units, phrases }
  })
}

const goldItems = positionals.flatMap(file => parseJsonl<GoldItem>(readFileSync(file, 'utf8')))
const batches = Array.from({ length: Math.ceil(goldItems.length / BATCH_SIZE) }, (_, index) =>
  goldItems.slice(index * BATCH_SIZE, (index + 1) * BATCH_SIZE)
)
mkdirSync(values.out, { recursive: true })

for (let run = 1; run <= runCount; run++) {
  const batchPredictions = await pool(batches, Number(values.concurrency), async (batch, index) => {
    const sentences = await analyzeBatch(batch.map(item => item.text).join('\n'))
    console.log(`run ${run}: batch ${index + 1}/${batches.length} done`)
    return mapSentencesToPredictions(batch, sentences)
  })
  const outFile = join(values.out, `${values.name}.run${run}.jsonl`)
  writeFileSync(
    outFile,
    batchPredictions
      .flat()
      .map(prediction => JSON.stringify(prediction))
      .join('\n') + '\n'
  )
  console.log(`wrote ${outFile}`)
}
