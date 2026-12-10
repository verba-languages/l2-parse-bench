/** A span of the sentence, found by its text. `occurrence` counts from 0 when the text appears more than once. */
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
  tags: string[]
  source: string
  note?: string
}

export type PredictedUnit = { text: string; reading?: string | null; lemma?: string | null }
export type Prediction = {
  id: string
  units: PredictedUnit[]
  /** Character offsets into the gold text, end exclusive. Absent when the tool does not find phrases. */
  phrases?: { start: number; end: number }[]
}

/**
 * A cut next to one of these is always allowed. The middle dot and the hyphen are left out on purpose, so that
 * ジョン・F・ケネディ and Wi-Fi can be scored as one unit.
 */
const PUNCTUATION = /[\s　。、，,．.！!？?「」『』（）()【】［］[\]…‥〜~：:；;"'”“’‘♪]/

const isPunctuation = (ch: string | undefined) => ch !== undefined && PUNCTUATION.test(ch)

export type Cuts = { required: Set<number>; allowed: Set<number> }

/** Reads the `|` and `+` marks of `item.units`. Throws when the marks do not spell `item.text`. */
export function parseCuts(item: Pick<GoldItem, 'id' | 'text' | 'units'>): Cuts {
  const required = new Set<number>()
  const allowed = new Set<number>()
  let plain = ''
  for (const ch of item.units) {
    if (ch === '|') required.add(plain.length)
    else if (ch === '+') allowed.add(plain.length)
    else plain += ch
  }
  if (plain !== item.text)
    throw new Error(`${item.id}: units "${plain}" do not spell text "${item.text}"`)
  for (let i = 1; i < item.text.length; i++) {
    if (isPunctuation(item.text[i - 1]) || isPunctuation(item.text[i])) allowed.add(i)
  }
  for (const n of [...required, ...allowed]) {
    if (n <= 0 || n >= item.text.length) {
      required.delete(n)
      allowed.delete(n)
    }
  }
  for (const n of required) allowed.delete(n)
  return { required, allowed }
}

export function locate(text: string, ref: SpanRef): [number, number] | null {
  let at = -1
  for (let i = 0; i <= (ref.occurrence ?? 0); i++) {
    at = text.indexOf(ref.span, at + 1)
    if (at < 0) return null
  }
  return [at, at + ref.span.length]
}

export type AlignedUnit = PredictedUnit & { start: number; end: number }

/**
 * Places each predicted unit in the gold text, in order. A tool may leave out punctuation and spaces, but nothing
 * else: a unit that changes the text, or text no unit covers, makes the whole sentence unscorable (null).
 */
export function align(text: string, units: PredictedUnit[]): AlignedUnit[] | null {
  const out: AlignedUnit[] = []
  let at = 0
  for (const unit of units) {
    if (unit.text === '') continue
    while (!text.startsWith(unit.text, at) && isPunctuation(text[at])) at++
    if (!text.startsWith(unit.text, at)) return null
    out.push({ ...unit, start: at, end: at + unit.text.length })
    at += unit.text.length
  }
  for (; at < text.length; at++) if (!isPunctuation(text[at])) return null
  return out
}

export const toHiragana = (s: string) =>
  s.replace(/[ァ-ヶ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60)).replace(/\s/g, '')

const asList = (v: string | string[]) => (Array.isArray(v) ? v : [v])

export type ItemScore = {
  id: string
  aligned: boolean
  /** Required cuts the tool did not make: two words given as one. */
  merged: number[]
  /** Cuts the tool made inside a word. */
  split: number[]
  readings: { span: string; pass: boolean; got: string }[]
  lemmas: { span: string; pass: boolean; got: string }[]
  /** Null when the tool does not find phrases. */
  phrases: { span: string; pass: boolean }[] | null
  /** The tool's units, joined with " / ", for the failure list. */
  got: string
}

export function scoreItem(item: GoldItem, prediction: Prediction | undefined): ItemScore {
  const { required, allowed } = parseCuts(item)
  const units = prediction ? align(item.text, prediction.units) : null
  const got = prediction ? prediction.units.map(u => u.text).join(' / ') : '(no prediction)'
  const phrasesFound = prediction?.phrases !== undefined
  if (!units) {
    return {
      id: item.id,
      aligned: false,
      merged: [...required],
      split: [],
      readings: (item.readings ?? []).map(r => ({ span: r.span, pass: false, got: 'unaligned' })),
      lemmas: (item.lemmas ?? []).map(l => ({ span: l.span, pass: false, got: 'unaligned' })),
      phrases: phrasesFound ? (item.phrases ?? []).map(p => ({ span: p.span, pass: false })) : null,
      got,
    }
  }
  const made = new Set(
    units.flatMap(u => [u.start, u.end]).filter(n => n > 0 && n < item.text.length)
  )
  const covering = (s: number, e: number) => units.filter(u => u.start < e && u.end > s)
  const spanOf = (ref: SpanRef) => {
    const at = locate(item.text, ref)
    if (!at) throw new Error(`${item.id}: span "${ref.span}" not found`)
    return at
  }

  const readings = (item.readings ?? []).map(r => {
    const [s, e] = spanOf(r)
    const reading = toHiragana(
      covering(s, e)
        .map(u => u.reading ?? u.text)
        .join('')
    )
    return {
      span: r.span,
      pass: asList(r.reading).some(x => reading.includes(toHiragana(x))),
      got: reading,
    }
  })
  const lemmas = (item.lemmas ?? []).map(l => {
    const [s] = spanOf(l)
    const unit = units.find(u => u.start <= s && u.end > s)
    const lemma = unit?.lemma ?? ''
    return { span: l.span, pass: asList(l.lemma).includes(lemma), got: lemma || '(none)' }
  })

  // A phrase may start or end anywhere between the gold phrase and the nearest required cut or punctuation mark around
  // it, so that a tool which keeps an ending or particle on the phrase is not marked wrong for it.
  const hardCuts = [0, item.text.length, ...required]
  for (let n = 1; n < item.text.length; n++) {
    if (isPunctuation(item.text[n - 1]) || isPunctuation(item.text[n])) hardCuts.push(n)
  }
  const phrases = phrasesFound
    ? (item.phrases ?? []).map(p => {
        const [s, e] = spanOf(p)
        let lo = Math.max(...hardCuts.filter(n => n <= s))
        if (p.slot) {
          // The slot holds one word: the word the span starts inside, or else the word before it. When that word ends a
          // gold phrase of its own, the slot holds that whole phrase, as 気にする does in 気にしなくていい.
          if (lo === s) lo = Math.max(...hardCuts.filter(n => n < s), 0)
          for (const q of item.phrases ?? []) {
            if (q === p) continue
            const [qs, qe] = spanOf(q)
            if (qs < lo && qe > lo && qe <= s) lo = qs
          }
        }
        const hi = Math.min(...hardCuts.filter(n => n >= e))
        return {
          span: p.span,
          pass: prediction!.phrases!.some(
            f => f.start >= lo && f.start <= s && f.end >= e && f.end <= hi
          ),
        }
      })
    : null

  return {
    id: item.id,
    aligned: true,
    merged: [...required].filter(n => !made.has(n)),
    split: [...made].filter(n => !required.has(n) && !allowed.has(n)),
    readings,
    lemmas,
    phrases,
    got,
  }
}

export const parseJsonl = <T>(source: string): T[] =>
  source
    .split('\n')
    .filter(line => line.trim() !== '')
    .map(line => JSON.parse(line) as T)
