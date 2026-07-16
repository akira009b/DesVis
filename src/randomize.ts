// エフェクトスタックのランダム生成。破綻した絵(真っ黒/真っ白)になりにくいよう、
// 一部パラメータには MAX_OVERRIDE で上限を設けている。

import { EFFECTS } from './effects'
import { createEffect, type EffectInstance } from './store'
import type { SignalKey } from './audio/engine'

const POOL = [
  'grain',
  'halftone',
  'chroma',
  'vhs',
  'displace',
  'pixelsort',
  'feedback',
  'posterize',
  'pixelate',
  'blocknoise',
  'slitscan',
  'vignette',
]

// 全レンジだと壊れた絵になりやすいパラメータは上限を絞る(key は `${type}.${param}`)
const MAX_OVERRIDE: Record<string, number> = {
  'displace.amount': 0.4,
  'chroma.amount': 0.5,
  'grain.amount': 0.5,
  'blocknoise.amount': 0.5,
  'feedback.amount': 0.85,
  'pixelate.cells': 120,
}

const SIGNALS: SignalKey[] = ['low', 'mid', 'high', 'level', 'beat', 'lfo']

export function randomizeStack(): EffectInstance[] {
  // 2〜4 個をプールから重複なしで選ぶ。ただし feedback と slitscan はどちらか1つまで
  // (両方積むと画面が固まって見えがち)。
  const pool = [...POOL]
  const count = 2 + Math.floor(Math.random() * 3)
  const chosen: string[] = []
  let hasFeedbackLike = false
  while (chosen.length < count && pool.length > 0) {
    const idx = Math.floor(Math.random() * pool.length)
    const type = pool.splice(idx, 1)[0]
    if ((type === 'feedback' || type === 'slitscan') && hasFeedbackLike) continue
    chosen.push(type)
    if (type === 'feedback' || type === 'slitscan') hasFeedbackLike = true
  }

  const effects = chosen.map((type) => {
    const fx = createEffect(type)
    const def = EFFECTS[type]
    for (const p of def.params) {
      let v = p.min + (p.max - p.min) * Math.random()
      const override = MAX_OVERRIDE[`${type}.${p.key}`]
      if (override !== undefined) v = Math.min(v, override)
      if (p.step) v = Math.round(v / p.step) * p.step
      fx.params[p.key] = Math.min(Math.max(v, p.min), p.max)
    }
    return fx
  })

  // ランダムに 1〜2 個のパラメータへマッピングを付ける
  const mapCount = Math.min(1 + Math.floor(Math.random() * 2), effects.length)
  for (let i = 0; i < mapCount; i++) {
    const fx = effects[Math.floor(Math.random() * effects.length)]
    const def = EFFECTS[fx.type]
    const p = def.params[Math.floor(Math.random() * def.params.length)]
    const signal = SIGNALS[Math.floor(Math.random() * SIGNALS.length)]
    fx.mappings[p.key] = { signal, amount: 0.3 + Math.random() * 0.5 }
  }

  return effects
}
