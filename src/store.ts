import { create } from 'zustand'
import { EFFECTS } from './effects'
import type { ResolvedEffect } from './gl/renderer'
import type { SignalKey } from './audio/engine'
import { loadScenes, saveScenes, invalidateSceneCache, type Scene } from './scenes'

export interface Mapping {
  signal: SignalKey
  amount: number // -1..1: シグナル×レンジ幅をベース値に加算
}

export interface EffectInstance {
  id: string
  type: string
  enabled: boolean
  params: Record<string, number>
  mappings: Partial<Record<string, Mapping>>
}

let nextId = 1

export function createEffect(type: string): EffectInstance {
  const def = EFFECTS[type]
  const params: Record<string, number> = {}
  for (const p of def.params) params[p.key] = p.def
  return { id: `fx${nextId++}`, type, enabled: true, params, mappings: {} }
}

export type SourceKind = 'image' | 'video' | null

export interface ExportProgress {
  frame: number
  total: number
}

export interface TextLayer {
  enabled: boolean
  text: string // \n で複数行
  size: number // 高さ比 0.02..0.4
  color: string // '#f2ead8'
  x: number // 0..1(中央 0.5)
  y: number // 0..1(中央 0.5)
}

export const DEFAULT_TEXT_LAYER: TextLayer = {
  enabled: false,
  text: '',
  size: 0.12,
  color: '#f2ead8',
  x: 0.5,
  y: 0.5,
}

// null = ソースサイズ(従来動作)。指定時は固定解像度に cover-fit クロップする。
export interface ExportSize {
  w: number
  h: number
  label: string
}

export const EXPORT_SIZES: ExportSize[] = [
  { w: 1920, h: 1080, label: '1920×1080 (YouTube)' },
  { w: 1080, h: 1080, label: '1080×1080 (正方形)' },
  { w: 1080, h: 1920, label: '1080×1920 (縦型)' },
  { w: 3840, h: 2160, label: '3840×2160 (4K)' },
]

export interface ExportRange {
  start: number
  end: number
}

// エフェクトスタックの Undo/Redo 履歴。ストア外のモジュール変数で保持する
// (zustand の state に履歴配列を丸ごと積むと再レンダリングコストが無駄にかかるため)。
let past: EffectInstance[][] = []
let future: EffectInstance[][] = []
let lastPushAt = 0
let lastPushKey = ''
let opCounter = 0

// スライダーの連続ドラッグ(同一パラメータへの 500ms 以内の連続変更)は1操作として
// まとめる。構造操作(add/remove/move/toggle/setEffects)は呼び出しごとにユニークな
// key を渡すことで常に個別の履歴として積む。
function snapshot(key: string, current: EffectInstance[]) {
  const now = Date.now()
  if (key === lastPushKey && now - lastPushAt < 500) return
  past.push(structuredClone(current))
  if (past.length > 50) past.shift()
  future = []
  lastPushAt = now
  lastPushKey = key
}

interface AppState {
  effects: EffectInstance[]
  canUndo: boolean
  canRedo: boolean
  undo: () => void
  redo: () => void
  hasSource: boolean
  sourceName: string
  sourceKind: SourceKind
  hasAudio: boolean
  audioName: string
  playing: boolean
  exporting: boolean
  exportProgress: ExportProgress | null
  textLayer: TextLayer
  setTextLayer: (t: Partial<TextLayer>) => void
  exportSize: ExportSize | null
  setExportSize: (s: ExportSize | null) => void
  exportRange: ExportRange | null
  setExportRange: (r: ExportRange | null) => void
  lfoPeriod: number
  setLfoPeriod: (v: number) => void
  scenes: Scene[]
  scenesEnabled: boolean
  setScenes: (s: Scene[]) => void
  setScenesEnabled: (v: boolean) => void
  addEffect: (type: string) => void
  removeEffect: (id: string) => void
  moveEffect: (id: string, dir: -1 | 1) => void
  toggleEffect: (id: string) => void
  setParam: (id: string, key: string, value: number) => void
  setMapping: (id: string, key: string, m: Mapping | undefined) => void
  setEffects: (fx: EffectInstance[]) => void
  patch: (
    p: Partial<
      Pick<
        AppState,
        | 'hasSource'
        | 'sourceName'
        | 'sourceKind'
        | 'hasAudio'
        | 'audioName'
        | 'playing'
        | 'exporting'
        | 'exportProgress'
      >
    >,
  ) => void
}

export const useApp = create<AppState>((set) => ({
  effects: [],
  canUndo: false,
  canRedo: false,
  undo: () =>
    set((s) => {
      if (past.length === 0) return {}
      future.unshift(structuredClone(s.effects))
      const effects = past.pop()!
      return { effects, canUndo: past.length > 0, canRedo: true }
    }),
  redo: () =>
    set((s) => {
      if (future.length === 0) return {}
      past.push(structuredClone(s.effects))
      const effects = future.shift()!
      return { effects, canUndo: true, canRedo: future.length > 0 }
    }),
  hasSource: false,
  sourceName: '',
  sourceKind: null,
  hasAudio: false,
  audioName: '',
  playing: false,
  exporting: false,
  exportProgress: null,
  textLayer: DEFAULT_TEXT_LAYER,
  setTextLayer: (t) => set((s) => ({ textLayer: { ...s.textLayer, ...t } })),
  exportSize: null,
  setExportSize: (exportSize) => set({ exportSize }),
  exportRange: null,
  setExportRange: (exportRange) => set({ exportRange }),
  lfoPeriod: 4,
  setLfoPeriod: (v) => set({ lfoPeriod: Math.min(Math.max(v, 0.5), 32) }),
  scenes: loadScenes(),
  scenesEnabled: false,
  setScenes: (s) => {
    const sorted = [...s].sort((a, b) => a.time - b.time)
    saveScenes(sorted)
    invalidateSceneCache()
    set({ scenes: sorted })
  },
  setScenesEnabled: (v) => set({ scenesEnabled: v }),
  addEffect: (type) =>
    set((s) => {
      snapshot('op' + opCounter++, s.effects)
      return { effects: [...s.effects, createEffect(type)], canUndo: true, canRedo: false }
    }),
  removeEffect: (id) =>
    set((s) => {
      snapshot('op' + opCounter++, s.effects)
      return { effects: s.effects.filter((e) => e.id !== id), canUndo: true, canRedo: false }
    }),
  moveEffect: (id, dir) =>
    set((s) => {
      const i = s.effects.findIndex((e) => e.id === id)
      const j = i + dir
      if (i < 0 || j < 0 || j >= s.effects.length) return {}
      snapshot('op' + opCounter++, s.effects)
      const fx = [...s.effects]
      ;[fx[i], fx[j]] = [fx[j], fx[i]]
      return { effects: fx, canUndo: true, canRedo: false }
    }),
  toggleEffect: (id) =>
    set((s) => {
      snapshot('op' + opCounter++, s.effects)
      return {
        effects: s.effects.map((e) => (e.id === id ? { ...e, enabled: !e.enabled } : e)),
        canUndo: true,
        canRedo: false,
      }
    }),
  setParam: (id, key, value) =>
    set((s) => {
      snapshot(`param:${id}:${key}`, s.effects)
      return {
        effects: s.effects.map((e) => (e.id === id ? { ...e, params: { ...e.params, [key]: value } } : e)),
        canUndo: true,
        canRedo: false,
      }
    }),
  setMapping: (id, key, m) =>
    set((s) => {
      snapshot(`map:${id}:${key}`, s.effects)
      return {
        effects: s.effects.map((e) => (e.id === id ? { ...e, mappings: { ...e.mappings, [key]: m } } : e)),
        canUndo: true,
        canRedo: false,
      }
    }),
  setEffects: (fx) =>
    set((s) => {
      snapshot('op' + opCounter++, s.effects)
      return { effects: fx, canUndo: true, canRedo: false }
    }),
  patch: (p) => set(p),
}))

// ベース値 + オーディオマッピングから、この瞬間の実効ユニフォーム値を求める
export function resolveEffects(
  effects: EffectInstance[],
  signals: Record<SignalKey, number>,
): ResolvedEffect[] {
  const out: ResolvedEffect[] = []
  for (const e of effects) {
    if (!e.enabled) continue
    const def = EFFECTS[e.type]
    if (!def) continue
    const uniforms: Record<string, number> = {}
    for (const p of def.params) {
      let v = e.params[p.key] ?? p.def
      const m = e.mappings[p.key]
      if (m) v += m.amount * (p.max - p.min) * signals[m.signal]
      uniforms[p.key] = Math.min(Math.max(v, p.min), p.max)
    }
    out.push({ type: e.type, uniforms })
  }
  return out
}
