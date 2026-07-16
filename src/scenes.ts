// シーンタイムライン: 「時刻 + プリセット名」の組でエフェクトスタック全体を時刻切り替えする。
// プリセットは実体コピーではなく名前で参照するため、プリセットを保存し直せば
// シーン側にも自動的に反映される(参照先が消えたシーンは解決時に無視される)。

import { applyPreset, listPresets } from './presets'
import type { EffectInstance } from './store'

export interface Scene {
  id: string
  time: number // 開始秒
  presetName: string
}

const KEY = 'designvisual.scenes'

export function loadScenes(): Scene[] {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return (parsed as Scene[]).slice().sort((a, b) => a.time - b.time)
  } catch {
    return []
  }
}

export function saveScenes(scenes: Scene[]) {
  localStorage.setItem(KEY, JSON.stringify(scenes))
}

// プリセット名 → 実体化済み EffectInstance[] のキャッシュ。毎フレーム applyPreset()
// (id 再割当てを含むクローン)を呼ぶのを避けるため。プリセットの保存/削除時は
// invalidateSceneCache() で必ずクリアすること。
let stackCache = new Map<string, EffectInstance[] | null>()

export function invalidateSceneCache() {
  stackCache = new Map()
}

function effectsForPreset(presetName: string): EffectInstance[] | null {
  if (!stackCache.has(presetName)) {
    const p = listPresets().find((p) => p.name === presetName)
    stackCache.set(presetName, p ? applyPreset(p) : null)
  }
  return stackCache.get(presetName)!
}

// t 時点のシーンを選ぶ: time <= t の最後のシーン。t が最初のシーンより前なら最初のシーン。
export function pickScene(scenes: Scene[], t: number): Scene | null {
  if (scenes.length === 0) return null
  let picked = scenes[0]
  for (const sc of scenes) {
    if (sc.time <= t) picked = sc
    else break
  }
  return picked
}

// プレビュー・書き出し共通の入口。シーンモード OFF・シーンなし・参照先プリセット欠落時は
// fallback(手動スタック)を返す。
export function resolveStackForTime(
  scenesEnabled: boolean,
  scenes: Scene[],
  fallback: EffectInstance[],
  t: number,
): EffectInstance[] {
  if (!scenesEnabled || scenes.length === 0) return fallback
  const sc = pickScene(scenes, t)
  if (!sc) return fallback
  return effectsForPreset(sc.presetName) ?? fallback
}
