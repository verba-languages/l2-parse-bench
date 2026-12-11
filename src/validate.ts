/**
 * Checks gold files before they are used. Structural errors stop the benchmark.
 * For Japanese, optional JMdict checks run when --jmdict is given or JMdict_e.gz is present.
 *
 *   npx tsx src/validate.ts languages/ja/public.jsonl
 *   npx tsx src/validate.ts --jmdict JMdict_e.gz languages/ja/public.jsonl
 */
import { existsSync, readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { locate, parseCuts, parseJsonl, type GoldItem } from './benchmark'
import { getLanguage, inferLanguage } from './languages'
import { validateJapaneseWithJmdict } from '../languages/ja/validate'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    lang: { type: 'string' },
    jmdict: { type: 'string' },
  },
})
if (positionals.length === 0) throw new Error('give at least one gold file')

const language = values.lang ? getLanguage(values.lang) : inferLanguage(positionals)
const errors: string[] = []
const warnings: string[] = []
const entries: { where: string; item: GoldItem }[] = []
const seenIds = new Set<string>()
const seenTexts = new Set<string>()

for (const file of positionals) {
  for (const item of parseJsonl<GoldItem>(readFileSync(file, 'utf8'))) {
    const where = `${file} ${item.id}`
    if (seenIds.has(item.id)) errors.push(`${where}: duplicate id`)
    if (seenTexts.has(item.text)) errors.push(`${where}: duplicate text`)
    seenIds.add(item.id)
    seenTexts.add(item.text)

    if (/[|+]/.test(item.text)) errors.push(`${where}: text contains | or +`)
    if (!item.source || !Array.isArray(item.tags) || item.tags.length === 0) {
      errors.push(`${where}: needs source and tags`)
    }

    try {
      parseCuts(item, language)
    } catch (error) {
      errors.push(`${where}: ${(error as Error).message}`)
      continue
    }

    for (const ref of [...(item.readings ?? []), ...(item.lemmas ?? []), ...(item.phrases ?? [])]) {
      if (!locate(item.text, ref)) {
        errors.push(`${where}: span "${ref.span}" (occurrence ${ref.occurrence ?? 0}) not in text`)
      }
    }
    entries.push({ where, item })
  }
}

if (language.code === 'ja') {
  const jmdictPath = values.jmdict ?? (existsSync('JMdict_e.gz') ? 'JMdict_e.gz' : undefined)
  if (jmdictPath) {
    warnings.push(...validateJapaneseWithJmdict(entries, jmdictPath))
  } else {
    console.log(
      'note: JMdict_e.gz not found; skipped Japanese dictionary checks (pass --jmdict <path> to enable)'
    )
  }
}

for (const warning of warnings) console.log(`warning ${warning}`)
for (const error of errors) console.log(`ERROR ${error}`)
console.log(
  `${entries.length} items (${language.name}), ${errors.length} errors, ${warnings.length} warnings`
)
process.exit(errors.length ? 1 : 0)
