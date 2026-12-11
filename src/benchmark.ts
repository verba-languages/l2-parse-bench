export type SpanRef = { span: string; occurrence?: number }

export type GoldItem = {
  id: string
  text: string
  /** `text` with `|` where a cut is required and `+` where a cut is allowed. No mark means no cut. */
  units: string
  readings?: (SpanRef & { reading: string | string[] })[]
  lemmas?: (SpanRef & { lemma: string | string[] })[]
  /** `slot`: a grammar pattern that may also hold the word before it. */
  phrases?: (SpanRef & { slot?: boolean; note?: string })[]
  /** Set true when `phrases` lists every phrase in the sentence, so extra predictions count as false positives. */
  phrasesExhaustive?: boolean
  tags: string[]
  source: string
  note?: string
}

export type PredictedUnit = { text: string; reading?: string | null; lemma?: string | null }
export type PredictedPhrase = { start: number; end: number }

export type Prediction = {
  id: string
  units: PredictedUnit[]
  /** Character offsets into the gold text, end exclusive. Absent when the tool does not find phrases. */
  phrases?: PredictedPhrase[]
}

export type LanguageConfig = {
  code: string
  name: string
  punctuation: RegExp
  /** Characters matched by `punctuation` that should stay attached to words (such as hyphens or middle dots). */
  nonPunctuation?: RegExp
  normalizeReading?: (text: string) => string
  /** Returns true when characters outside a reading span are already phonetic, so their expected reading is known directly. */
  isPhonetic?: (text: string) => boolean
}

/**
 * Fallback punctuation pattern for languages without a custom config. Hyphen and middle dot are excluded
 * so hyphenated compounds and foreign names can be scored as one unit.
 */
const DEFAULT_PUNCTUATION = /[\s\p{P}]/u
const DEFAULT_NON_PUNCTUATION = /[-・]/

export const DEFAULT_LANGUAGE: LanguageConfig = {
  code: 'default',
  name: 'Generic',
  punctuation: DEFAULT_PUNCTUATION,
  nonPunctuation: DEFAULT_NON_PUNCTUATION,
  normalizeReading: text => text.replace(/\s+/g, '').trim(),
}

function isPunctuationChar(char: string | undefined, language: LanguageConfig): boolean {
  if (char === undefined) return false
  if (language.nonPunctuation?.test(char)) return false
  return language.punctuation.test(char)
}

export type Cuts = { required: Set<number>; allowed: Set<number> }

export function parseCuts(
  item: Pick<GoldItem, 'id' | 'text' | 'units'>,
  language: LanguageConfig = DEFAULT_LANGUAGE
): Cuts {
  const required = new Set<number>()
  const allowed = new Set<number>()
  let plainText = ''

  for (const char of item.units) {
    if (char === '|') required.add(plainText.length)
    else if (char === '+') allowed.add(plainText.length)
    else plainText += char
  }
  if (plainText !== item.text) {
    throw new Error(`${item.id}: units "${plainText}" do not spell text "${item.text}"`)
  }

  for (let index = 1; index < item.text.length; index++) {
    if (
      isPunctuationChar(item.text[index - 1], language) ||
      isPunctuationChar(item.text[index], language)
    ) {
      allowed.add(index)
    }
  }

  for (const cutIndex of [...required, ...allowed]) {
    if (cutIndex <= 0 || cutIndex >= item.text.length) {
      required.delete(cutIndex)
      allowed.delete(cutIndex)
    }
  }
  for (const cutIndex of required) allowed.delete(cutIndex)

  return { required, allowed }
}

export function locate(text: string, ref: SpanRef): [number, number] | null {
  let index = -1
  for (let count = 0; count <= (ref.occurrence ?? 0); count++) {
    index = text.indexOf(ref.span, index + 1)
    if (index < 0) return null
  }
  return [index, index + ref.span.length]
}

export type AlignedUnit = PredictedUnit & { start: number; end: number }

/**
 * Places each predicted unit in the gold text, in order. A tool may omit punctuation and spaces,
 * because some tokenizers drop them. Any other mismatch makes the sentence unscorable (null).
 */
export function align(
  text: string,
  units: PredictedUnit[],
  language: LanguageConfig = DEFAULT_LANGUAGE
): AlignedUnit[] | null {
  const aligned: AlignedUnit[] = []
  let cursor = 0

  for (const unit of units) {
    if (unit.text === '') continue
    while (!text.startsWith(unit.text, cursor) && isPunctuationChar(text[cursor], language)) {
      cursor++
    }
    if (!text.startsWith(unit.text, cursor)) return null
    aligned.push({ ...unit, start: cursor, end: cursor + unit.text.length })
    cursor += unit.text.length
  }

  for (; cursor < text.length; cursor++) {
    if (!isPunctuationChar(text[cursor], language)) return null
  }
  return aligned
}

const toArray = (value: string | string[]): string[] => (Array.isArray(value) ? value : [value])

export type PhraseStats = {
  matched: number
  gold: number
  predicted: number
  invalid: number
  exhaustive: boolean
}

export type ItemScore = {
  id: string
  aligned: boolean
  merged: number[]
  split: number[]
  readings: { span: string; pass: boolean; got: string }[]
  lemmas: { span: string; pass: boolean; got: string }[]
  phrases: { span: string; pass: boolean }[] | null
  phraseStats: PhraseStats | null
  got: string
}

function collectHardCuts(text: string, required: Set<number>, language: LanguageConfig): number[] {
  // Required cuts and punctuation form hard boundaries that a valid reading, lemma, or phrase cannot cross.
  const cuts = [0, text.length, ...required]
  for (let index = 1; index < text.length; index++) {
    if (isPunctuationChar(text[index - 1], language) || isPunctuationChar(text[index], language)) {
      cuts.push(index)
    }
  }
  return cuts
}

function hardBoundsForSpan(hardCuts: number[], spanStart: number, spanEnd: number): [number, number] {
  const minStart = Math.max(...hardCuts.filter(cut => cut <= spanStart))
  const maxEnd = Math.min(...hardCuts.filter(cut => cut >= spanEnd))
  return [minStart, maxEnd]
}

function requireSpan(item: GoldItem, ref: SpanRef): [number, number] {
  const bounds = locate(item.text, ref)
  if (!bounds) throw new Error(`${item.id}: span "${ref.span}" not found`)
  return bounds
}

function scoreReadings(
  item: GoldItem,
  units: AlignedUnit[],
  hardCuts: number[],
  language: LanguageConfig
): ItemScore['readings'] {
  const normalize = language.normalizeReading ?? (text => text.replace(/\s+/g, '').trim())
  const isPhonetic = language.isPhonetic ?? (() => false)

  return (item.readings ?? []).map(readingCheck => {
    const [spanStart, spanEnd] = requireSpan(item, readingCheck)
    const coveringUnits = units.filter(unit => unit.start < spanEnd && unit.end > spanStart)
    // Treat empty strings the same as null/undefined so tokenizers that emit "" for OOV words match LLMs that emit null.
    const gotReading = normalize(coveringUnits.map(unit => unit.reading || unit.text).join(''))
    if (coveringUnits.length === 0) return { span: readingCheck.span, pass: false, got: '' }

    const coveredStart = coveringUnits[0]!.start
    const coveredEnd = coveringUnits[coveringUnits.length - 1]!.end
    const [minStart, maxEnd] = hardBoundsForSpan(hardCuts, spanStart, spanEnd)
    if (coveredStart < minStart || coveredEnd > maxEnd) {
      return { span: readingCheck.span, pass: false, got: gotReading }
    }

    const prefix = item.text.slice(coveredStart, spanStart)
    const suffix = item.text.slice(spanEnd, coveredEnd)
    const expectedReadings = toArray(readingCheck.reading).map(normalize)

    let pass = false
    if (prefix === '' && suffix === '') {
      pass = expectedReadings.includes(gotReading)
    } else if (language.isPhonetic && (!prefix || isPhonetic(prefix)) && (!suffix || isPhonetic(suffix))) {
      const normalizedPrefix = normalize(prefix)
      const normalizedSuffix = normalize(suffix)
      pass = expectedReadings.some(
        expected => gotReading === `${normalizedPrefix}${expected}${normalizedSuffix}`
      )
    } else if (language.isPhonetic && prefix === '') {
      pass = expectedReadings.some(
        expected => gotReading.startsWith(expected) && gotReading.length > expected.length
      )
    } else if (language.isPhonetic && suffix === '') {
      pass = expectedReadings.some(
        expected => gotReading.endsWith(expected) && gotReading.length > expected.length
      )
    }

    return { span: readingCheck.span, pass, got: gotReading }
  })
}

function scoreLemmas(item: GoldItem, units: AlignedUnit[], hardCuts: number[]): ItemScore['lemmas'] {
  return (item.lemmas ?? []).map(lemmaCheck => {
    const [spanStart, spanEnd] = requireSpan(item, lemmaCheck)
    const [minStart, maxEnd] = hardBoundsForSpan(hardCuts, spanStart, spanEnd)
    const unit = units.find(candidate => candidate.start <= spanStart && candidate.end > spanStart)
    const lemma = unit?.lemma ?? ''
    const staysWithinWord = unit !== undefined && unit.start >= minStart && unit.end <= maxEnd
    return {
      span: lemmaCheck.span,
      pass: staysWithinWord && toArray(lemmaCheck.lemma).includes(lemma),
      got: lemma || '(none)',
    }
  })
}

function scorePhrases(
  item: GoldItem,
  predictedPhrases: PredictedPhrase[],
  hardCuts: number[],
  language: LanguageConfig
): { phrases: { span: string; pass: boolean }[]; phraseStats: PhraseStats } {
  const validPredicted: PredictedPhrase[] = []
  let invalidCount = 0

  for (const predicted of predictedPhrases) {
    const isValid =
      Number.isInteger(predicted.start) &&
      Number.isInteger(predicted.end) &&
      predicted.start >= 0 &&
      predicted.end <= item.text.length &&
      predicted.start < predicted.end
    if (isValid) validPredicted.push(predicted)
    else invalidCount++
  }

  const matchedPredictedIndices = new Set<number>()
  const goldPhrases = item.phrases ?? []

  const phrases = goldPhrases.map(goldPhrase => {
    const [spanStart, spanEnd] = requireSpan(item, goldPhrase)
    let [minStart, maxEnd] = hardBoundsForSpan(hardCuts, spanStart, spanEnd)

    if (goldPhrase.slot) {
      // A slot holds one word before the pattern (skipping any intervening spaces or punctuation), or a gold phrase ending in that word.
      if (minStart === spanStart) {
        let previousWordEnd = spanStart
        while (previousWordEnd > 0 && isPunctuationChar(item.text[previousWordEnd - 1], language)) {
          previousWordEnd--
        }
        minStart = Math.max(...hardCuts.filter(cut => cut < previousWordEnd), 0)
      }
      for (const otherPhrase of goldPhrases) {
        if (otherPhrase === goldPhrase) continue
        const [otherStart, otherEnd] = requireSpan(item, otherPhrase)
        if (otherStart < minStart && otherEnd > minStart && otherEnd <= spanStart) {
          minStart = otherStart
        }
      }
    }

    const matchIndex = validPredicted.findIndex(
      (predicted, index) =>
        !matchedPredictedIndices.has(index) &&
        predicted.start >= minStart &&
        predicted.start <= spanStart &&
        predicted.end >= spanEnd &&
        predicted.end <= maxEnd
    )
    if (matchIndex >= 0) matchedPredictedIndices.add(matchIndex)
    return { span: goldPhrase.span, pass: matchIndex >= 0 }
  })

  return {
    phrases,
    phraseStats: {
      matched: phrases.filter(result => result.pass).length,
      gold: phrases.length,
      predicted: predictedPhrases.length,
      invalid: invalidCount,
      exhaustive: item.phrasesExhaustive === true,
    },
  }
}

export function scoreItem(
  item: GoldItem,
  prediction: Prediction | undefined,
  language: LanguageConfig = DEFAULT_LANGUAGE
): ItemScore {
  const { required, allowed } = parseCuts(item, language)
  const units = prediction ? align(item.text, prediction.units, language) : null
  const got = prediction ? prediction.units.map(unit => unit.text).join(' / ') : '(no prediction)'
  const hasPhrases = prediction?.phrases !== undefined

  if (!units) {
    const goldPhraseCount = (item.phrases ?? []).length
    return {
      id: item.id,
      aligned: false,
      merged: [...required],
      split: [],
      readings: (item.readings ?? []).map(reading => ({
        span: reading.span,
        pass: false,
        got: 'unaligned',
      })),
      lemmas: (item.lemmas ?? []).map(lemma => ({
        span: lemma.span,
        pass: false,
        got: 'unaligned',
      })),
      phrases: hasPhrases ? (item.phrases ?? []).map(phrase => ({ span: phrase.span, pass: false })) : null,
      phraseStats: hasPhrases
        ? {
            matched: 0,
            gold: goldPhraseCount,
            predicted: prediction!.phrases!.length,
            invalid: 0,
            exhaustive: item.phrasesExhaustive === true,
          }
        : null,
      got,
    }
  }

  const madeCuts = new Set(
    units
      .flatMap(unit => [unit.start, unit.end])
      .filter(cutIndex => cutIndex > 0 && cutIndex < item.text.length)
  )
  const hardCuts = collectHardCuts(item.text, required, language)
  const phraseResult = hasPhrases
    ? scorePhrases(item, prediction!.phrases!, hardCuts, language)
    : null

  return {
    id: item.id,
    aligned: true,
    merged: [...required].filter(cutIndex => !madeCuts.has(cutIndex)),
    split: [...madeCuts].filter(cutIndex => !required.has(cutIndex) && !allowed.has(cutIndex)),
    readings: scoreReadings(item, units, hardCuts, language),
    lemmas: scoreLemmas(item, units, hardCuts),
    phrases: phraseResult?.phrases ?? null,
    phraseStats: phraseResult?.phraseStats ?? null,
    got,
  }
}

export const parseJsonl = <T>(source: string): T[] =>
  source
    .split('\n')
    .filter(line => line.trim() !== '')
    .map(line => JSON.parse(line) as T)

/** Inserts `⟨` at UTF-16 cut indices so surrogate pairs stay aligned with `parseCuts` offsets. */
export function markCuts(text: string, cuts: number[]): string {
  const sorted = [...new Set(cuts)]
    .filter(cutIndex => cutIndex > 0 && cutIndex < text.length)
    .sort((left, right) => left - right)
  let output = ''
  let previousIndex = 0
  for (const cutIndex of sorted) {
    output += `${text.slice(previousIndex, cutIndex)}⟨`
    previousIndex = cutIndex
  }
  return output + text.slice(previousIndex)
}
