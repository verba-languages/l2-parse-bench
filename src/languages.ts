import { DEFAULT_LANGUAGE, type LanguageConfig } from './benchmark'
import { jaConfig } from '../languages/ja/config'

const LANGUAGES = new Map<string, LanguageConfig>([[jaConfig.code, jaConfig]])

export function getLanguage(code: string | undefined): LanguageConfig {
  if (!code) return DEFAULT_LANGUAGE
  const found = LANGUAGES.get(code.toLowerCase())
  if (!found) {
    throw new Error(
      `Unknown language "${code}". Registered languages: ${[...LANGUAGES.keys()].join(', ')}`
    )
  }
  return found
}

export function inferLanguage(filePaths: string[]): LanguageConfig {
  for (const file of filePaths) {
    const match = file.match(/(?:^|[/\\])languages[/\\]([a-z]{2,3})(?:[/\\]|$)/i)
    if (match?.[1]) {
      const found = LANGUAGES.get(match[1].toLowerCase())
      if (found) return found
    }
  }
  return DEFAULT_LANGUAGE
}
