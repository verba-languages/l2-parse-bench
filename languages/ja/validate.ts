import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import type { GoldItem } from '../../src/benchmark'
import { toHiragana } from './config'

const KANJI_OR_KATAKANA = /^[\p{Script=Han}\p{Script=Katakana}ー々]+$/u
const trailingCore = (text: string) => text.match(/[\p{Script=Han}\p{Script=Katakana}ー々]+$/u)?.[0] ?? ''
const leadingCore = (text: string) => text.match(/^[\p{Script=Han}\p{Script=Katakana}ー々]+/u)?.[0] ?? ''

/**
 * Compares Japanese gold items against JMdict_e.gz and returns warnings for disagreements.
 * Warnings are advisory because names, numbers, and slang are often absent from JMdict.
 */
export function validateJapaneseWithJmdict(
  entries: { where: string; item: GoldItem }[],
  jmdictPath: string
): string[] {
  const readingsByForm = new Map<string, Set<string>>()
  const rawBytes = readFileSync(jmdictPath)
  const xml = (jmdictPath.endsWith('.gz') ? gunzipSync(rawBytes) : rawBytes).toString('utf8')

  for (const entry of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const kanjiForms = [...entry[1]!.matchAll(/<keb>([^<]+)<\/keb>/g)].map(match => match[1]!)
    const kanaForms = [...entry[1]!.matchAll(/<reb>([^<]+)<\/reb>/g)].map(match => match[1]!)
    for (const form of [...kanjiForms, ...kanaForms]) {
      const readings = readingsByForm.get(form) ?? new Set<string>()
      for (const kana of kanaForms) readings.add(kana)
      readingsByForm.set(form, readings)
    }
  }
  const inJmdict = (word: string) => readingsByForm.has(word)

  const warnings: string[] = []
  for (const { where, item } of entries) {
    for (const readingCheck of item.readings ?? []) {
      const knownReadings = [...(readingsByForm.get(readingCheck.span) ?? [])].map(toHiragana)
      const givenReadings = (
        Array.isArray(readingCheck.reading) ? readingCheck.reading : [readingCheck.reading]
      ).map(toHiragana)
      if (knownReadings.length > 0 && !givenReadings.some(reading => knownReadings.includes(reading))) {
        warnings.push(
          `${where}: reading ${givenReadings.join('/')} for ${readingCheck.span} is not one JMdict lists (${knownReadings.join(', ')})`
        )
      }
    }

    for (const lemmaCheck of item.lemmas ?? []) {
      const givenLemmas = Array.isArray(lemmaCheck.lemma) ? lemmaCheck.lemma : [lemmaCheck.lemma]
      if (!givenLemmas.some(inJmdict)) {
        warnings.push(
          `${where}: no dictionary form of ${lemmaCheck.span} is a JMdict word (${givenLemmas.join(', ')})`
        )
      }
    }

    const pieces = item.units.split(/[|+]/)
    const marks = item.units.match(/[|+]/g) ?? []
    for (const piece of pieces) {
      if (piece.length >= 3 && KANJI_OR_KATAKANA.test(piece) && !inJmdict(piece)) {
        warnings.push(`${where}: "${piece}" has no cut but JMdict does not list it`)
      }
    }
    marks.forEach((mark, index) => {
      const leftTail = trailingCore(pieces[index]!)
      const rightHead = leadingCore(pieces[index + 1]!)
      const joined = leftTail + rightHead
      if (mark === '|' && leftTail && rightHead && inJmdict(joined)) {
        warnings.push(`${where}: required cut inside "${joined}", which JMdict lists as one word`)
      }
    })
  }
  return warnings
}
