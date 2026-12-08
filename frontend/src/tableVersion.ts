import type { TableView } from './types'

/**
 * The last authoritative snapshot credential this tab has seen.
 * `table_revision` is `<backend-process-instance>:<version>`, so a page that
 * survived a backend restart can never write into the new table. Write
 * requests send it as X-Table-Revision; reads refresh it.
 */
let revision: string | undefined

export function currentTableRevision(): string | undefined {
  return revision
}

export function rememberTableRevision(view: TableView | null | undefined): void {
  const next = view?.table_revision
  if (typeof next === 'string' && /^[0-9a-f]{32}:\d+$/.test(next)) revision = next
}

export function resetTableRevision(): void {
  revision = undefined
}

// Diagnostics / legacy helpers: the numeric suffix only, never used as a
// standalone write credential.
export function currentTableVersion(): number | undefined {
  if (!revision) return undefined
  const value = Number(revision.slice(revision.lastIndexOf(':') + 1))
  return Number.isSafeInteger(value) ? value : undefined
}

export function resetTableVersion(): void {
  resetTableRevision()
}
