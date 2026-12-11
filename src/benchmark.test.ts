import { describe, expect, it } from 'vitest'
import { DEFAULT_LANGUAGE, markCuts, parseCuts, scoreItem, type GoldItem } from './benchmark'
import { getLanguage, inferLanguage } from './languages'
import { pool } from './pool'
import { jaConfig } from '../languages/ja/config'

const item: GoldItem = {
  id: 't',
  text: '腹が立った。',
  units: '腹+が|立っ+た。',
  readings: [{ span: '腹', reading: 'はら' }],
  lemmas: [{ span: '立っ', lemma: ['立つ'] }],
  phrases: [{ span: '腹が立っ' }],
  tags: ['test'],
  source: 'test',
}

describe('parseCuts', () => {
  it('reads required and allowed cuts, and allows every cut next to punctuation', () => {
    const { required, allowed } = parseCuts(item, jaConfig)
    expect([...required]).toEqual([2])
    expect([...allowed].sort()).toEqual([1, 4, 5])
  })

  it('throws when the marks do not spell the text', () => {
    expect(() => parseCuts({ ...item, units: '腹|が|立った' }, jaConfig)).toThrow()
  })
})

describe('scoreItem', () => {
  it('passes a short-unit and a long-unit tool alike', () => {
    const short = scoreItem(
      item,
      {
        id: 't',
        units: [
          { text: '腹', reading: 'ハラ' },
          { text: 'が' },
          { text: '立っ', lemma: '立つ' },
          { text: 'た' },
          { text: '。' },
        ],
        phrases: [{ start: 0, end: 5 }],
      },
      jaConfig
    )
    const long = scoreItem(
      item,
      {
        id: 't',
        units: [
          { text: '腹が', reading: 'はらが' },
          { text: '立った', lemma: '立つ' },
        ],
        phrases: [{ start: 0, end: 4 }],
      },
      jaConfig
    )
    for (const s of [short, long]) {
      expect(s).toMatchObject({ aligned: true, merged: [], split: [] })
      expect([...s.readings, ...s.lemmas, ...s.phrases!].every(c => c.pass)).toBe(true)
    }
  })

  it('rejects readings with extra wrong characters or merged across required cuts', () => {
    const noisyShort = scoreItem(
      item,
      {
        id: 't',
        units: [
          { text: '腹', reading: 'はらばか' },
          { text: 'が' },
          { text: '立った', lemma: '立つ' },
        ],
      },
      jaConfig
    )
    expect(noisyShort.readings[0]!.pass).toBe(false)

    const noisyLong = scoreItem(
      item,
      {
        id: 't',
        units: [
          { text: '腹が', reading: 'はらばか' },
          { text: '立った', lemma: '立つ' },
        ],
      },
      jaConfig
    )
    expect(noisyLong.readings[0]!.pass).toBe(false)

    const merged = scoreItem(
      item,
      {
        id: 't',
        units: [{ text: '腹が立った', reading: 'はらがたった', lemma: '立つ' }],
      },
      jaConfig
    )
    expect(merged.readings[0]!.pass).toBe(false)
    expect(merged.lemmas[0]!.pass).toBe(false)
  })

  it('counts a missed required cut as merged and a cut inside a word as split', () => {
    const s = scoreItem(item, { id: 't', units: [{ text: '腹が立' }, { text: 'った' }] }, jaConfig)
    expect(s.merged).toEqual([2])
    expect(s.split).toEqual([3])
    expect(s.phrases).toBeNull()
    expect(s.phraseStats).toBeNull()
  })

  it('fails a phrase that runs past the next required cut', () => {
    const wide = { ...item, text: '腹が立って寝た。', units: '腹+が|立っ+て|寝+た。' }
    const s = scoreItem(
      wide,
      {
        id: 't',
        units: [{ text: '腹が立って寝た。' }],
        phrases: [{ start: 0, end: 7 }],
      },
      jaConfig
    )
    expect(s.phrases![0]!.pass).toBe(false)
  })

  it('tracks phrase stats including predicted count and invalid offsets', () => {
    const exhaustiveItem: GoldItem = { ...item, phrasesExhaustive: true }
    const s = scoreItem(
      exhaustiveItem,
      {
        id: 't',
        units: [{ text: '腹が' }, { text: '立った。' }],
        phrases: [
          { start: 0, end: 4 },
          { start: 0, end: 5 },
          { start: -1, end: 2 },
        ],
      },
      jaConfig
    )
    expect(s.phrases![0]!.pass).toBe(true)
    expect(s.phraseStats).toEqual({
      matched: 1,
      gold: 1,
      predicted: 3,
      invalid: 1,
      exhaustive: true,
    })
  })

  it('lets a slot pattern hold the word before it, or a phrase ending in that word, and no further', () => {
    const base = { ...item, readings: [], lemmas: [] }
    const decided = { ...base, text: '部に入ることにした。', units: '部+に|入る|こと+に|し+た。' }
    const pattern = { span: 'ことにし', slot: true }
    const phrase = (start: number, end: number, text = decided.text) => ({
      id: 't',
      units: [{ text }],
      phrases: [{ start, end }],
    })
    expect(
      scoreItem({ ...decided, phrases: [pattern] }, phrase(2, 8), jaConfig).phrases![0]!.pass
    ).toBe(true)
    expect(
      scoreItem({ ...decided, phrases: [pattern] }, phrase(0, 8), jaConfig).phrases![0]!.pass
    ).toBe(false)

    const worry = { ...base, text: '気にしなくていい。', units: '気+に|し+なく+て|いい。' }
    const nested = [{ span: '気にし' }, { span: 'なくていい', slot: true }]
    const outer = (phrases: typeof nested) =>
      scoreItem({ ...worry, phrases }, phrase(0, 8, worry.text), jaConfig).phrases!.at(-1)!.pass
    expect(outer(nested)).toBe(true)
    expect(outer([nested[1]!])).toBe(false)
  })

  it('marks output that changes the text as unaligned', () => {
    expect(scoreItem(item, { id: 't', units: [{ text: '腹が立つ' }] }, jaConfig).aligned).toBe(
      false
    )
  })

  it('treats empty reading strings the same as null and normalizes half-width katakana', () => {
    const kanaItem: GoldItem = {
      id: 'k',
      text: 'はら',
      units: 'はら',
      readings: [{ span: 'はら', reading: 'はら' }],
      tags: ['test'],
      source: 'test',
    }
    const emptyReading = scoreItem(
      kanaItem,
      { id: 'k', units: [{ text: 'はら', reading: '' }] },
      jaConfig
    )
    expect(emptyReading.readings[0]!.pass).toBe(true)

    const halfWidth = scoreItem(
      item,
      {
        id: 't',
        units: [
          { text: '腹', reading: 'ﾊﾗ' },
          { text: 'が' },
          { text: '立った。', lemma: '立つ' },
        ],
      },
      jaConfig
    )
    expect(halfWidth.readings[0]!.pass).toBe(true)
  })

  it('steps back over spaces for slot patterns in space-separated languages', () => {
    const enItem: GoldItem = {
      id: 'en-1',
      text: 'He gave up.',
      units: 'He |gave |up.',
      phrases: [{ span: 'up', slot: true }],
      tags: ['test'],
      source: 'test',
    }
    const pass = scoreItem(
      enItem,
      {
        id: 'en-1',
        units: [{ text: 'He' }, { text: 'gave' }, { text: 'up' }, { text: '.' }],
        phrases: [{ start: 3, end: 10 }],
      },
      DEFAULT_LANGUAGE
    )
    const tooWide = scoreItem(
      enItem,
      {
        id: 'en-1',
        units: [{ text: 'He' }, { text: 'gave' }, { text: 'up' }, { text: '.' }],
        phrases: [{ start: 0, end: 10 }],
      },
      DEFAULT_LANGUAGE
    )
    expect(pass.phrases![0]!.pass).toBe(true)
    expect(tooWide.phrases![0]!.pass).toBe(false)
  })

  it('scores non-Japanese sentences with DEFAULT_LANGUAGE', () => {
    const ko: GoldItem = {
      id: 'ko-1',
      text: '학교에 갔다.',
      units: '학교+에 |갔+다.',
      lemmas: [{ span: '갔', lemma: '가다' }],
      tags: ['test'],
      source: 'test',
    }
    const s = scoreItem(
      ko,
      {
        id: 'ko-1',
        units: [
          { text: '학교' },
          { text: '에' },
          { text: '갔', lemma: '가다' },
          { text: '다' },
          { text: '.' },
        ],
      },
      DEFAULT_LANGUAGE
    )
    expect(s).toMatchObject({ aligned: true, merged: [], split: [] })
    expect(s.lemmas[0]!.pass).toBe(true)
  })
})

describe('markCuts', () => {
  it('places markers accurately when text contains surrogate pairs', () => {
    const text = '😀腹が立った'
    // 😀 takes 2 UTF-16 code units, so 腹 starts at index 2 and 立 starts at index 4.
    expect(markCuts(text, [2, 4])).toBe('😀⟨腹が⟨立った')
  })
})

describe('languages', () => {
  it('resolves Japanese by code and infers it from languages/ja paths', () => {
    expect(getLanguage('ja')).toBe(jaConfig)
    expect(inferLanguage(['languages/ja/public.jsonl'])).toBe(jaConfig)
    expect(inferLanguage(['other/file.jsonl'])).toBe(DEFAULT_LANGUAGE)
  })
})

describe('pool', () => {
  it('handles NaN concurrency safely without dropping items', async () => {
    const result = await pool([1, 2, 3], Number.NaN, async value => value * 2)
    expect(result).toEqual([2, 4, 6])
  })
})
