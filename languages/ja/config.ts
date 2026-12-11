import type { LanguageConfig } from '../../src/benchmark'

/**
 * The middle dot and the hyphen are omitted on purpose so that names like ジョン・F・ケネディ
 * and Latin words like Wi-Fi can be scored as one unit.
 */
export const JA_PUNCTUATION = /[\s　。、，,．.！!？?「」『』（）()【】［］[\]…‥〜~：:；;"'”“’‘♪]/

export const toHiragana = (s: string) =>
  s
    .normalize('NFKC')
    .replace(/[ァ-ヶ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60))
    .replace(/\s/g, '')

const KANA_ONLY = /^[\p{Script=Hiragana}\p{Script=Katakana}ー\s]+$/u

export const jaConfig: LanguageConfig = {
  code: 'ja',
  name: 'Japanese',
  punctuation: JA_PUNCTUATION,
  normalizeReading: toHiragana,
  isPhonetic: s => KANA_ONLY.test(s),
}
