/**
 * Checks gold files before they are used. Errors stop the benchmark. Warnings are JMdict disagreements for a person to
 * read, because names, numbers and slang are often missing from JMdict on purpose.
 *
 *   npx tsx src/validate.ts --jmdict JMdict_e.gz data/*.jsonl
 *
 * JMdict_e.gz is the English JMdict file from https://www.edrdg.org/jmdict/j_jmdict.html.
 */
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { parseArgs } from 'node:util'
import { locate, parseCuts, parseJsonl, toHiragana, type GoldItem } from './benchmark'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { jmdict: { type: 'string', default: 'JMdict_e.gz' } },
})
if (positionals.length === 0) throw new Error('give at least one gold file')

/** Every spelling and reading in JMdict, and the readings of the entries it belongs to. */
const readingsByForm = new Map<string, Set<string>>()
const raw = readFileSync(values.jmdict)
const xml = (values.jmdict.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8')
for (const entry of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
  const kanji = [...entry[1]!.matchAll(/<keb>([^<]+)<\/keb>/g)].map(m => m[1]!)
  const kana = [...entry[1]!.matchAll(/<reb>([^<]+)<\/reb>/g)].map(m => m[1]!)
  for (const form of [...kanji, ...kana]) {
    const readings = readingsByForm.get(form) ?? new Set<string>()
    for (const r of kana) readings.add(r)
    readingsByForm.set(form, readings)
  }
}
const inJmdict = (s: string) => readingsByForm.has(s)

/** Runs of kanji and katakana, the characters a compound word is written in. */
const CORE = /^[\p{Script=Han}\p{Script=Katakana}ー々]+$/u
const coreTail = (s: string) => s.match(/[\p{Script=Han}\p{Script=Katakana}ー々]+$/u)?.[0] ?? ''
const coreHead = (s: string) => s.match(/^[\p{Script=Han}\p{Script=Katakana}ー々]+/u)?.[0] ?? ''

const errors: string[] = []
const warnings: string[] = []
const ids = new Set<string>()
const texts = new Set<string>()
let count = 0

for (const file of positionals) {
  for (const item of parseJsonl<GoldItem>(readFileSync(file, 'utf8'))) {
    count++
    const where = `${file} ${item.id}`
    if (ids.has(item.id)) errors.push(`${where}: duplicate id`)
    if (texts.has(item.text)) errors.push(`${where}: duplicate text`)
    ids.add(item.id)
    texts.add(item.text)
    if (/[|+]/.test(item.text)) errors.push(`${where}: text contains | or +`)
    if (!item.source || !Array.isArray(item.tags) || item.tags.length === 0)
      errors.push(`${where}: needs source and tags`)
    try {
      parseCuts(item)
    } catch (e) {
      errors.push(`${where}: ${(e as Error).message}`)
      continue
    }
    for (const ref of [...(item.readings ?? []), ...(item.lemmas ?? []), ...(item.phrases ?? [])]) {
      if (!locate(item.text, ref))
        errors.push(`${where}: span "${ref.span}" (occurrence ${ref.occurrence ?? 0}) not in text`)
    }

    for (const r of item.readings ?? []) {
      const known = [...(readingsByForm.get(r.span) ?? [])].map(toHiragana)
      const given = (Array.isArray(r.reading) ? r.reading : [r.reading]).map(toHiragana)
      if (known.length && !given.some(g => known.includes(g))) {
        warnings.push(
          `${where}: reading ${given.join('/')} for ${r.span} is not one JMdict lists (${known.join(', ')})`
        )
      }
    }
    for (const l of item.lemmas ?? []) {
      const given = Array.isArray(l.lemma) ? l.lemma : [l.lemma]
      if (!given.some(inJmdict))
        warnings.push(
          `${where}: no dictionary form of ${l.span} is a JMdict word (${given.join(', ')})`
        )
    }

    const pieces = item.units.split(/[|+]/)
    const marks = item.units.match(/[|+]/g) ?? []
    for (const piece of pieces) {
      if (piece.length >= 3 && CORE.test(piece) && !inJmdict(piece)) {
        warnings.push(`${where}: "${piece}" has no cut but JMdict does not list it`)
      }
    }
    marks.forEach((mark, i) => {
      const joined = coreTail(pieces[i]!) + coreHead(pieces[i + 1]!)
      if (mark === '|' && coreTail(pieces[i]!) && coreHead(pieces[i + 1]!) && inJmdict(joined)) {
        warnings.push(`${where}: required cut inside "${joined}", which JMdict lists as one word`)
      }
    })
  }
}

for (const w of warnings) console.log(`warning ${w}`)
for (const e of errors) console.log(`ERROR ${e}`)
console.log(`${count} items, ${errors.length} errors, ${warnings.length} warnings`)
process.exit(errors.length ? 1 : 0)
