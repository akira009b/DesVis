// エフェクトスタックのプリセット保存/読み込み(localStorage)。
// 将来 EFFECTS の type やパラメータ定義が変わっても壊れないよう、
// 保存されたプリセットの中に存在しない type / key は読み込み時に無視する。

import { EFFECTS } from './effects'
import { createEffect, type EffectInstance, type Mapping } from './store'

interface PresetEffect {
  type: string
  enabled: boolean
  params: Record<string, number>
  mappings: Partial<Record<string, Mapping>>
}

export interface Preset {
  name: string
  effects: PresetEffect[]
}

const KEY = 'designvisual.presets'

export function listPresets(): Preset[] {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function savePreset(name: string, effects: EffectInstance[]) {
  const presets = listPresets().filter((p) => p.name !== name)
  const entry: Preset = {
    name,
    effects: effects.map((e) => ({
      type: e.type,
      enabled: e.enabled,
      params: { ...e.params },
      mappings: { ...e.mappings },
    })),
  }
  presets.push(entry)
  localStorage.setItem(KEY, JSON.stringify(presets))
}

export function deletePreset(name: string) {
  const presets = listPresets().filter((p) => p.name !== name)
  localStorage.setItem(KEY, JSON.stringify(presets))
}

export function applyPreset(preset: Preset): EffectInstance[] {
  const result: EffectInstance[] = []
  for (const pe of preset.effects) {
    const def = EFFECTS[pe.type]
    if (!def) continue
    const fx = createEffect(pe.type)
    fx.enabled = pe.enabled
    for (const p of def.params) {
      if (typeof pe.params[p.key] === 'number') fx.params[p.key] = pe.params[p.key]
    }
    for (const p of def.params) {
      const m = pe.mappings[p.key]
      if (m && typeof m.amount === 'number' && typeof m.signal === 'string') {
        fx.mappings[p.key] = m
      }
    }
    result.push(fx)
  }
  return result
}
