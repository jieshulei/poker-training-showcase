import { useState } from 'react'
import type { TableStyle } from '../types'

const PRESETS = [
  { name: '混合桌', style: { version: 1, tightness: 'balanced', opening: 'medium' } },
  { name: '松跟小注桌', style: { version: 1, tightness: 'loose', opening: 'small' } },
  { name: '大开池多人桌', style: { version: 1, tightness: 'loose', opening: 'large' } },
] as const

export const DEFAULT_STYLE: TableStyle = PRESETS[0].style

const TIGHTNESS = {
  tight: { label: '偏紧', preview: '对手更挑起手牌' },
  balanced: { label: '适中', preview: '入池谨慎和愿意跟进的对手同桌' },
  loose: { label: '偏松', preview: '同样的价格下，更多对手愿意跟进' },
}

const OPENING = {
  small: { label: '小', range: '2–4' },
  medium: { label: '中', range: '4–6' },
  large: { label: '大', range: '10–20' },
}

function matches(left: TableStyle, right: TableStyle) {
  return left.tightness === right.tightness && left.opening === right.opening
}

export function styleName(style: TableStyle | null | undefined) {
  if (!style) return '首版桌风'
  return PRESETS.find(preset => matches(style, preset.style))?.name ??
    `${TIGHTNESS[style.tightness].label} · ${OPENING[style.opening].label}开池`
}

export function stylePreview(style: TableStyle) {
  return `${TIGHTNESS[style.tightness].preview}。无人平跟时，首次加注通常至 ${OPENING[style.opening].range} bb（大盲注）。`
}

export function TableStylePicker({ value, disabled, onChange }: {
  value: TableStyle; disabled: boolean; onChange: (style: TableStyle) => void
}) {
  const [custom, setCustom] = useState(() => !PRESETS.some(preset => matches(value, preset.style)))
  return (
    <div className="style-picker">
      <div className="style-picker__choices" role="group" aria-label="桌风预设">
        {PRESETS.map(preset => (
          <button key={preset.name} type="button" className="btn" disabled={disabled}
            aria-pressed={!custom && matches(value, preset.style)}
            onClick={() => { setCustom(false); onChange(preset.style) }}>{preset.name}</button>
        ))}
        <button type="button" className="btn" disabled={disabled}
          aria-pressed={custom} onClick={() => setCustom(!custom)}>自定义</button>
      </div>
      {custom && (
        <div className="style-picker__fields">
          <label>入池松紧
            <select disabled={disabled} value={value.tightness}
              onChange={event => onChange({ ...value, tightness: event.target.value as TableStyle['tightness'] })}>
              {Object.entries(TIGHTNESS).map(([key, choice]) => <option key={key} value={key}>{choice.label}</option>)}
            </select>
          </label>
          <label>常规开池尺度
            <select disabled={disabled} value={value.opening}
              onChange={event => onChange({ ...value, opening: event.target.value as TableStyle['opening'] })}>
              {Object.entries(OPENING).map(([key, choice]) => (
                <option key={key} value={key}>{choice.label} · {choice.range} 个大盲注</option>
              ))}
            </select>
          </label>
        </div>
      )}
      <p className="style-picker__preview" aria-live="polite">{stylePreview(value)}</p>
    </div>
  )
}
