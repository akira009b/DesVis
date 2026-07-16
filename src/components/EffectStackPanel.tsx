import { useState } from 'react'
import { EFFECTS, EFFECT_ORDER, type ParamDef } from '../effects'
import { useApp, type EffectInstance, type Mapping } from '../store'
import { audioEngine, SIGNAL_LABELS, type SignalKey } from '../audio/engine'
import { applyPreset, deletePreset, listPresets, savePreset } from '../presets'
import { randomizeStack } from '../randomize'
import { invalidateSceneCache, type Scene } from '../scenes'

function SceneSection() {
  const scenes = useApp((s) => s.scenes)
  const scenesEnabled = useApp((s) => s.scenesEnabled)
  const setScenes = useApp((s) => s.setScenes)
  const setScenesEnabled = useApp((s) => s.setScenesEnabled)
  const [presets, setPresets] = useState(() => listPresets())

  const refresh = () => setPresets(listPresets())

  const addScene = () => {
    if (presets.length === 0) return
    const time = Math.round(audioEngine.currentTime * 10) / 10
    const scene: Scene = { id: `sc${Date.now()}`, time, presetName: presets[0].name }
    setScenes([...scenes, scene])
  }

  const updateScene = (id: string, patch: Partial<Scene>) => {
    setScenes(scenes.map((sc) => (sc.id === id ? { ...sc, ...patch } : sc)))
  }

  const removeScene = (id: string) => {
    setScenes(scenes.filter((sc) => sc.id !== id))
  }

  return (
    <details className="text-section" open={scenesEnabled}>
      <summary onClick={refresh}>シーン</summary>
      <label className="toggle text-toggle">
        <input
          type="checkbox"
          checked={scenesEnabled}
          onChange={(e) => setScenesEnabled(e.target.checked)}
        />
        <span>シーンモード</span>
      </label>
      {presets.length === 0 && <p className="hint">先にプリセットを保存してください。</p>}
      {scenes.map((sc) => (
        <div className="scene-row" key={sc.id}>
          <input
            type="number"
            className="range-input"
            step={0.1}
            min={0}
            value={sc.time}
            onChange={(e) => updateScene(sc.id, { time: Number(e.target.value) })}
          />
          <select
            className={presets.some((p) => p.name === sc.presetName) ? '' : 'scene-missing'}
            value={sc.presetName}
            onChange={(e) => updateScene(sc.id, { presetName: e.target.value })}
          >
            {!presets.some((p) => p.name === sc.presetName) && (
              <option value={sc.presetName}>{sc.presetName}(見つかりません)</option>
            )}
            {presets.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>
          <button onClick={() => removeScene(sc.id)} title="このシーンを削除">
            ×
          </button>
        </div>
      ))}
      <button disabled={presets.length === 0} onClick={addScene} title="現在の再生位置にシーンを追加">
        + 現在位置に追加
      </button>
    </details>
  )
}

function TextLayerSection() {
  const textLayer = useApp((s) => s.textLayer)
  const setTextLayer = useApp((s) => s.setTextLayer)

  return (
    <details className="text-section" open={textLayer.enabled}>
      <summary>テキスト</summary>
      <label className="toggle text-toggle">
        <input
          type="checkbox"
          checked={textLayer.enabled}
          onChange={(e) => setTextLayer({ enabled: e.target.checked })}
        />
        <span>表示</span>
      </label>
      <textarea
        className="text-input"
        value={textLayer.text}
        onChange={(e) => setTextLayer({ text: e.target.value })}
        placeholder={'SOUND\n& VISION'}
        rows={2}
      />
      <div className="param-row">
        <span className="param-label">サイズ</span>
        <input
          type="range"
          min={0.02}
          max={0.4}
          step={0.005}
          value={textLayer.size}
          onChange={(e) => setTextLayer({ size: Number(e.target.value) })}
        />
        <span className="param-value">{textLayer.size.toFixed(2)}</span>
      </div>
      <div className="param-row">
        <span className="param-label">色</span>
        <input
          className="text-color"
          type="color"
          value={textLayer.color}
          onChange={(e) => setTextLayer({ color: e.target.value })}
        />
      </div>
      <div className="param-row">
        <span className="param-label">X</span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={textLayer.x}
          onChange={(e) => setTextLayer({ x: Number(e.target.value) })}
        />
        <span className="param-value">{textLayer.x.toFixed(2)}</span>
      </div>
      <div className="param-row">
        <span className="param-label">Y</span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={textLayer.y}
          onChange={(e) => setTextLayer({ y: Number(e.target.value) })}
        />
        <span className="param-value">{textLayer.y.toFixed(2)}</span>
      </div>
    </details>
  )
}

export function EffectStackPanel() {
  const effects = useApp((s) => s.effects)
  const addEffect = useApp((s) => s.addEffect)
  const setEffects = useApp((s) => s.setEffects)
  const canUndo = useApp((s) => s.canUndo)
  const canRedo = useApp((s) => s.canRedo)
  const undo = useApp((s) => s.undo)
  const redo = useApp((s) => s.redo)
  const [sel, setSel] = useState(EFFECT_ORDER[0])
  const [presets, setPresets] = useState(() => listPresets())
  const [presetSel, setPresetSel] = useState('')
  const [savingName, setSavingName] = useState<string | null>(null)

  const refresh = () => setPresets(listPresets())

  const scenesEnabled = useApp((s) => s.scenesEnabled)
  const scenes = useApp((s) => s.scenes)

  const confirmSavePreset = () => {
    const name = (savingName ?? '').trim()
    if (!name) return
    savePreset(name, effects)
    invalidateSceneCache()
    refresh()
    setPresetSel(name)
    setSavingName(null)
  }

  const onSelectPreset = (name: string) => {
    setPresetSel(name)
    const preset = presets.find((p) => p.name === name)
    if (preset) setEffects(applyPreset(preset))
  }

  const onDeletePreset = () => {
    if (!presetSel) return
    deletePreset(presetSel)
    invalidateSceneCache()
    setPresetSel('')
    refresh()
  }

  return (
    <aside className="panel">
      <div className="panel-head">
        <h2>エフェクトスタック</h2>
        <div className="add-row">
          <select value={sel} onChange={(e) => setSel(e.target.value)}>
            {EFFECT_ORDER.map((t) => (
              <option key={t} value={t}>
                {EFFECTS[t].label}
              </option>
            ))}
          </select>
          <button onClick={() => addEffect(sel)}>+ 追加</button>
        </div>
        <div className="add-row history-row">
          <button onClick={undo} disabled={!canUndo} title="元に戻す (Cmd/Ctrl+Z)">
            ↩︎
          </button>
          <button onClick={redo} disabled={!canRedo} title="やり直す (Shift+Cmd/Ctrl+Z)">
            ↪︎
          </button>
          <button onClick={() => setEffects(randomizeStack())} title="スタックをランダム生成">
            🎲 ランダム
          </button>
        </div>
        {savingName === null ? (
          <div className="add-row preset-row">
            <select value={presetSel} onChange={(e) => onSelectPreset(e.target.value)}>
              <option value="">プリセット…</option>
              {presets.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                </option>
              ))}
            </select>
            <button onClick={() => setSavingName('')} title="現在のスタックを保存">
              保存
            </button>
            <button onClick={onDeletePreset} disabled={!presetSel} title="選択中のプリセットを削除">
              ×
            </button>
          </div>
        ) : (
          <div className="add-row preset-row">
            <input
              className="preset-name-input"
              autoFocus
              value={savingName}
              placeholder="プリセット名"
              onChange={(e) => setSavingName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  confirmSavePreset()
                } else if (e.key === 'Escape') {
                  setSavingName(null)
                }
              }}
            />
            <button onClick={confirmSavePreset} disabled={!savingName.trim()} title="保存を確定">
              ✓
            </button>
            <button onClick={() => setSavingName(null)} title="キャンセル">
              ×
            </button>
          </div>
        )}
        <TextLayerSection />
        <SceneSection />
      </div>
      <div className="stack">
        {scenesEnabled && scenes.length > 0 && (
          <p className="hint scene-notice">
            シーンモード中: 下のスタックはプレビュー/書き出しに使われません
          </p>
        )}
        {effects.length === 0 && (
          <p className="hint">
            エフェクトを追加すると上から順に適用されます。
            <br />♪ ボタンでパラメータをオーディオに反応させられます。
          </p>
        )}
        {effects.map((e, i) => (
          <EffectCard key={e.id} fx={e} index={i} count={effects.length} />
        ))}
      </div>
    </aside>
  )
}

function EffectCard({ fx, index, count }: { fx: EffectInstance; index: number; count: number }) {
  const def = EFFECTS[fx.type]
  const toggleEffect = useApp((s) => s.toggleEffect)
  const removeEffect = useApp((s) => s.removeEffect)
  const moveEffect = useApp((s) => s.moveEffect)

  return (
    <div className={`card${fx.enabled ? '' : ' off'}`}>
      <div className="card-head">
        <label className="toggle">
          <input type="checkbox" checked={fx.enabled} onChange={() => toggleEffect(fx.id)} />
          <span>{def.label}</span>
        </label>
        <div className="card-tools">
          <button disabled={index === 0} onClick={() => moveEffect(fx.id, -1)} title="上へ">
            ↑
          </button>
          <button disabled={index === count - 1} onClick={() => moveEffect(fx.id, 1)} title="下へ">
            ↓
          </button>
          <button onClick={() => removeEffect(fx.id)} title="削除">
            ×
          </button>
        </div>
      </div>
      {def.params.map((p) => (
        <ParamRow key={p.key} fxId={fx.id} p={p} value={fx.params[p.key] ?? p.def} mapping={fx.mappings[p.key]} />
      ))}
    </div>
  )
}

function ParamRow({
  fxId,
  p,
  value,
  mapping,
}: {
  fxId: string
  p: ParamDef
  value: number
  mapping: Mapping | undefined
}) {
  const setParam = useApp((s) => s.setParam)
  const setMapping = useApp((s) => s.setMapping)
  const mapped = !!mapping

  return (
    <div className="param">
      <div className="param-row">
        <span className="param-label">{p.label}</span>
        <input
          type="range"
          min={p.min}
          max={p.max}
          step={p.step ?? (p.max - p.min) / 200}
          value={value}
          onChange={(e) => setParam(fxId, p.key, Number(e.target.value))}
        />
        <span className="param-value">{fmt(p, value)}</span>
        <button
          className={`map-btn${mapped ? ' on' : ''}`}
          title="オーディオにマッピング"
          onClick={() => setMapping(fxId, p.key, mapped ? undefined : { signal: 'low', amount: 0.5 })}
        >
          ♪
        </button>
      </div>
      {mapping && (
        <div className="mapping-row">
          <select
            value={mapping.signal}
            onChange={(e) => setMapping(fxId, p.key, { ...mapping, signal: e.target.value as SignalKey })}
          >
            {(Object.keys(SIGNAL_LABELS) as SignalKey[]).map((k) => (
              <option key={k} value={k}>
                {SIGNAL_LABELS[k]}
              </option>
            ))}
          </select>
          <input
            type="range"
            min={-1}
            max={1}
            step={0.01}
            value={mapping.amount}
            onChange={(e) => setMapping(fxId, p.key, { ...mapping, amount: Number(e.target.value) })}
          />
          <span className="param-value">{mapping.amount.toFixed(2)}</span>
        </div>
      )}
    </div>
  )
}

function fmt(p: ParamDef, v: number) {
  return p.max - p.min > 20 ? v.toFixed(0) : v.toFixed(2)
}
