import { describe, expect, it } from 'vitest'
import { parseCuts, scoreItem, type GoldItem } from './benchmark'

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
    const { required, allowed } = parseCuts(item)
    expect([...required]).toEqual([2])
    expect([...allowed].sort()).toEqual([1, 4, 5])
  })

  it('throws when the marks do not spell the text', () => {
    expect(() => parseCuts({ ...item, units: '腹|が|立った' })).toThrow()
  })
})

describe('scoreItem', () => {
  it('passes a short-unit and a long-unit tool alike', () => {
    const short = scoreItem(item, {
      id: 't',
      units: [
        { text: '腹', reading: 'ハラ' },
        { text: 'が' },
        { text: '立っ', lemma: '立つ' },
        { text: 'た' },
        { text: '。' },
      ],
      phrases: [{ start: 0, end: 5 }],
    })
    const long = scoreItem(item, {
      id: 't',
      units: [
        { text: '腹が', reading: 'はらが' },
        { text: '立った', lemma: '立つ' },
      ],
      phrases: [{ start: 0, end: 4 }],
    })
    for (const s of [short, long]) {
      expect(s).toMatchObject({ aligned: true, merged: [], split: [] })
      expect([...s.readings, ...s.lemmas, ...s.phrases!].every(c => c.pass)).toBe(true)
    }
  })

  it('counts a missed required cut as merged and a cut inside a word as split', () => {
    const s = scoreItem(item, { id: 't', units: [{ text: '腹が立' }, { text: 'った' }] })
    expect(s.merged).toEqual([2])
    expect(s.split).toEqual([3])
    expect(s.phrases).toBeNull()
  })

  it('fails a phrase that runs past the next required cut', () => {
    const wide = { ...item, text: '腹が立って寝た。', units: '腹+が|立っ+て|寝+た。' }
    const s = scoreItem(wide, {
      id: 't',
      units: [{ text: '腹が立って寝た。' }],
      phrases: [{ start: 0, end: 7 }],
    })
    expect(s.phrases![0]!.pass).toBe(false)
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
    expect(scoreItem({ ...decided, phrases: [pattern] }, phrase(2, 8)).phrases![0]!.pass).toBe(true)
    expect(scoreItem({ ...decided, phrases: [pattern] }, phrase(0, 8)).phrases![0]!.pass).toBe(
      false
    )

    const worry = { ...base, text: '気にしなくていい。', units: '気+に|し+なく+て|いい。' }
    const nested = [{ span: '気にし' }, { span: 'なくていい', slot: true }]
    const outer = (phrases: typeof nested) =>
      scoreItem({ ...worry, phrases }, phrase(0, 8, worry.text)).phrases!.at(-1)!.pass
    expect(outer(nested)).toBe(true)
    expect(outer([nested[1]!])).toBe(false)
  })

  it('marks output that changes the text as unaligned', () => {
    expect(scoreItem(item, { id: 't', units: [{ text: '腹が立つ' }] }).aligned).toBe(false)
  })
})
