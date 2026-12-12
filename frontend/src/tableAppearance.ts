export const TABLE_MODES = [
  {id:'traditional',label:'经典牌桌'},
  {id:'focus',label:'专注模式'},
  {id:'lounge',label:'沉浸牌室'},
] as const

export const TABLE_SKINS = [
  { id: 'club', label: '青金绒面', color: '#076558' },
  { id: 'classic', label: '经典蓝', color: '#314c9d' },
  { id: 'pine', label: '墨绿', color: '#21483e' },
  { id: 'ring', label: '围桌绿', color: '#498366' },
  { id: 'notebook', label: '暖纸绒面', color: '#a48c58' },
] as const

export type TableMode = (typeof TABLE_MODES)[number]['id']
export type TableSkin = (typeof TABLE_SKINS)[number]['id']
export type TableAppearance = TableSkin | Exclude<TableMode,'traditional'>
const key = 'poker-training:table-appearance'
const skinKey = 'poker-training:traditional-skin'

export function isSkin(value: string | null): value is TableSkin {
  return TABLE_SKINS.some(item=>item.id===value)
}

export function loadTableSkin(): TableSkin {
  try {
    // Older installations stored only one flat appearance choice.
    const saved = localStorage.getItem(key)
    if (isSkin(saved)) return saved
    const previous = localStorage.getItem(skinKey)
    if (isSkin(previous)) return previous
  } catch { /* Storage may be disabled. */ }
  return 'club'
}

export function loadTableAppearance(): TableAppearance {
  const preview = new URLSearchParams(location.search).get('view')
  if (preview === 'focus' || preview === 'lounge') return preview
  try {
    const saved = localStorage.getItem(key)
    if (saved === 'focus' || saved === 'lounge') return saved
  } catch { /* Use the default table. */ }
  return loadTableSkin()
}

export function saveTableAppearance(appearance: TableAppearance, skin: TableSkin = isSkin(appearance) ? appearance : loadTableSkin()) {
  try {
    const url = new URL(location.href)
    if (url.searchParams.has('view')) {
      url.searchParams.delete('view')
      history.replaceState(history.state, '', url)
    }
  } catch { /* The preview can also run in a restricted webview. */ }
  try {
    localStorage.setItem(skinKey,skin)
    localStorage.setItem(key, appearance)
  } catch { /* React keeps both selections for this page. */ }
}
