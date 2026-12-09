export const TABLE_APPEARANCES = [
  { id: 'classic', label: '经典蓝', color: '#314c9d' },
  { id: 'pine', label: '墨绿', color: '#21483e' },
  { id: 'ring', label: '围桌绿', color: '#35604b' },
  { id: 'notebook', label: '暖纸绒面', color: '#647650' },
] as const

export type TableAppearance = (typeof TABLE_APPEARANCES)[number]['id']
const key = 'poker-training:table-appearance'

export function loadTableAppearance(): TableAppearance {
  try {
    const saved = localStorage.getItem(key)
    return TABLE_APPEARANCES.find(appearance => appearance.id === saved)?.id ?? 'classic'
  } catch {
    return 'classic'
  }
}

export function saveTableAppearance(appearance: TableAppearance) {
  try {
    localStorage.setItem(key, appearance)
  } catch {
    // The selection still applies in this page while storage is unavailable.
  }
}
