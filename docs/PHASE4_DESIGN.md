# Phase 4 詳細設計書 — 時間経過によるエフェクトの動的変化

**対象読者:** このリポジトリを初めて見る実装エージェント。先に [CLAUDE.md](../CLAUDE.md) を読むこと。
**前提:** Phase 1〜3 は実装済みで動作している([PHASE3_DESIGN.md](PHASE3_DESIGN.md) 参照)。
**進め方:** マイルストーン M1→M2 を順に実装する。**各マイルストーンの終わりに必ず
`npx tsc --noEmit` と、ブラウザでの検証手順を実行してから次に進む。**

検証時の注意(CLAUDE.md「ハマりどころ」より特に重要なもの):

- ブラウザコンソールから**新規モジュールパスの動的 import をしない**(Vite の再バンドルで
  暗黙のフルリロードが起き、module-scope シングルトンが分裂する)。検証は UI 操作
  (ボタン・スライダー・select)で行う。新ファイル追加後に console で確認したい場合は
  サーバー再起動 → フルリロード後に行う。
- タブ非表示だと rAF が止まる。時間経過の検証は「スクリーンショットを数秒空けて2枚」
  方式で行い、長い wait を挟むときはタブがフォアグラウンドである前提を置かない。

## 背景と目的

現状、MP4 書き出し中に変化するのは ♪ マッピングされたパラメータ(音声シグナル由来)と
シェーダー内の `u_time` アニメーションだけで、**ベース値・スタック構成は書き出し全体で
一律固定**。本フェーズで「時間経過による変化」を2段階で導入する:

| # | 内容 | 優先度 |
|---|------|--------|
| M1 | **TIME / LFO シグナル**: 進行度(0→1)と周期波を6・7番目のシグナルとして追加。既存の ♪ マッピング UI にそのまま現れる | 高 |
| M2 | **シーンタイムライン**: 「0秒からプリセットA、8秒からプリセットB」のように時刻でスタック全体を切り替える | 高 |

**やらないこと:** パラメータ単位のキーフレーム/タイムライン編集 UI(案C。A+B で不足する
場合に将来検討)、シーン間のクロスフェード(v1 はハードカット)、シーンの Undo 対応。

**設計の核:** 書き出しは既に「フレームごとに `resolveEffects()` を呼び直す」構造なので、
(a) シグナルを増やす(M1)、(b) resolveEffects に渡すスタックを時刻で選ぶ(M2)、の
2点だけでプレビューと書き出しの両方に同時に効く。動画エンコード部分は一切触らない。

## 変更ファイル一覧(全体像)

| ファイル | 変更 | 内容 |
|---------|------|------|
| `src/audio/engine.ts` | 変更 | SignalKey に `time` / `lfo` 追加、`METER_KEYS` 導入、update() で決定的に計算 |
| `src/audio/offline.ts` | 変更 | 同じ計算をオフライン側にも(lfoPeriod を引数で受ける) |
| `src/export/video.ts` | 変更 | EMPTY_SIGNALS 更新、lfoPeriod の受け渡し、M2 のシーン別スタック解決 |
| `src/store.ts` | 変更 | `lfoPeriod`、M2 の `scenes` / `scenesEnabled` |
| `src/scenes.ts` | 新規 | シーン型・localStorage 永続化・時刻→スタック解決(キャッシュ付き) |
| `src/components/Transport.tsx` | 変更 | メーターを METER_KEYS 基準に、LFO 周期入力 |
| `src/components/PreviewCanvas.tsx` | 変更 | M2: シーンモード時にスタックを時刻で選択 |
| `src/components/EffectStackPanel.tsx` | 変更 | M2: シーンセクション UI、プリセット保存/削除時のキャッシュ無効化 |
| `src/App.tsx` | 変更 | exportRange / lfoPeriod を audioEngine へ同期する useEffect |
| `src/randomize.ts` | 変更 | ランダムマッピングの候補に `lfo` を追加(`time` は入れない) |

---

## M1: TIME / LFO シグナル

### 設計

- **TIME**: 書き出し範囲内の進行度 0→1。範囲未指定ならオーディオ全体の 0→1。
  「曲の進行とともにグレインが強くなる」等のランプに使う。
- **LFO**: `0.5 + 0.5 * sin(2π * t / 周期)` の周期波(0..1)。周期はグローバル設定
  `lfoPeriod`(秒、デフォルト 4)。「色収差が4秒周期でうねる」等に使う。

両者とも**オーディオのタイムライン時刻**(プレビュー = `audioEngine.currentTime`、
書き出し = フレーム時刻 t)を基準に計算する。これによりプレビューと書き出しの
見た目が一致する(品質要件)。performance.now() は使わないこと。

### engine.ts の変更

```ts
export type SignalKey = 'low' | 'mid' | 'high' | 'level' | 'beat' | 'time' | 'lfo'

export const SIGNAL_LABELS: Record<SignalKey, string> = {
  low: 'LOW', mid: 'MID', high: 'HIGH', level: 'VOL', beat: 'BEAT',
  time: 'TIME', lfo: 'LFO',
}

// Transport のレベルメーターに出すのは音声由来の5本だけ(TIME/LFO はメーター不要)。
// マッピングの select は従来どおり SIGNAL_LABELS 全体を使う。
export const METER_KEYS: SignalKey[] = ['low', 'mid', 'high', 'level', 'beat']
```

`AudioEngine` クラスに公開フィールドを2つ追加(App.tsx の useEffect から同期する。
store を engine から import すると依存が循環するため、この向きで渡す):

```ts
// TIME の基準範囲。null ならオーディオ全体(0..duration)。App が exportRange を同期する
timeRange: { start: number; end: number } | null = null
// LFO の周期(秒)。App が store の lfoPeriod を同期する
lfoPeriod = 4
```

`signals` の初期値に `time: 0, lfo: 0` を追加。

`update()` の変更(順序が重要):

```ts
update() {
  const now = performance.now()
  const dt = ...(既存)
  this.lastUpdate = now

  // TIME / LFO は再生中かどうかに関わらず決定的に計算する(減衰させない)。
  // 停止中は currentTime が固定値なので値も固定される(仕様)。
  const ct = this.currentTime
  const rs = this.timeRange?.start ?? 0
  const re = this.timeRange?.end ?? this.duration
  this.signals.time = re > rs ? Math.min(Math.max((ct - rs) / (re - rs), 0), 1) : 0
  this.signals.lfo = 0.5 + 0.5 * Math.sin((2 * Math.PI * ct) / Math.max(this.lfoPeriod, 0.1))

  if (!this.analyser || !this.ctx || !this.playing) {
    // 減衰は音声由来のメーター5本だけ。time/lfo を巻き込まないこと
    for (const k of METER_KEYS) this.signals[k] *= 0.9
    for (let i = 0; i < this.vizData.length; i++) this.vizData[i] = Math.floor(this.vizData[i] * 0.9)
    return
  }
  ...(既存の FFT 解析)
  const target: Record<SignalKey, number> = {
    low: lowRaw, mid: ..., high: ..., level: ...,
    beat: 0, time: 0, lfo: 0, // ← 3つともスムージングループの対象外(下の continue 条件)
  }
  for (const k of Object.keys(target) as SignalKey[]) {
    if (k === 'beat' || k === 'time' || k === 'lfo') continue
    ...(既存の ATTACK/RELEASE スムージング)
  }
  this.signals.beat = this.beatDetector.update(lowRaw, dt)
}
```

**罠:** 既存コードは非再生時の減衰ループが `Object.keys(this.signals)` 全体を回している。
これを `METER_KEYS` に差し替えないと、停止中に time/lfo が 0.9 倍で減衰していく
(計算より後に上書きされるバグになる)。上のコード順(先に time/lfo を計算 → 減衰は
METER_KEYS のみ)を守ること。

### offline.ts の変更

`computeOfflineFrames` に第5引数を追加:

```ts
export function computeOfflineFrames(
  buffer: AudioBuffer, fps: number, start: number, end: number,
  lfoPeriod = 4,
): OfflineFrame[]
```

- `signals` の初期値に `time: 0, lfo: 0` を追加(FrameSignals の型が自動で要求する)。
- フレームループ内、`signals.beat = ...` の直後に:
  ```ts
  const rangeLen = end - start
  signals.time = rangeLen > 0 ? Math.min(Math.max((t - start) / rangeLen, 0), 1) : 0
  signals.lfo = 0.5 + 0.5 * Math.sin((2 * Math.PI * t) / Math.max(lfoPeriod, 0.1))
  ```
- `target` レコードにも `time: 0, lfo: 0` を足し、スムージングの continue 条件を
  engine.ts と同じ3キーに揃える。
- **LFO の位相はプレビューと合わせるため絶対時刻 t を使う**(`t - start` ではない)。
  TIME だけが range 基準の正規化。

### export/video.ts の変更

- `EMPTY_SIGNALS` に `time: 0, lfo: 0` を追加(型エラーで気づける)。
- `computeOfflineFrames(buffer, fps, start, end, useApp.getState().lfoPeriod)` に変更。

### store.ts の変更

```ts
// AppState に追加
lfoPeriod: number            // デフォルト 4
setLfoPeriod: (v: number) => void   // 0.5..32 にクランプして set
```

### App.tsx の変更

engine への同期 useEffect を1つ追加:

```ts
const lfoPeriod = useApp((s) => s.lfoPeriod)
useEffect(() => {
  audioEngine.timeRange = exportRange
  audioEngine.lfoPeriod = lfoPeriod
}, [exportRange, lfoPeriod])
```

### Transport.tsx の変更

1. メーターの列挙を `SIGNAL_LABELS` から `METER_KEYS` に差し替え
   (`(Object.keys(SIGNAL_LABELS) as SignalKey[])` → `METER_KEYS`)。
   ラベル表示は従来どおり `SIGNAL_LABELS[k]`。
2. 範囲入力の隣に LFO 周期入力を追加:
   ```tsx
   <div className="range-row" title="LFO シグナルの周期">
     <span className="range-label">LFO</span>
     <input type="number" className="range-input" step={0.5} min={0.5} max={32}
       value={lfoPeriod} onChange={(e) => setLfoPeriod(Number(e.target.value))} />
     <span>秒</span>
   </div>
   ```

### randomize.ts の変更

`SIGNALS` 配列に `'lfo'` を追加する。`'time'` は追加しない(単調増加のランプは
ランダム生成の文脈では意図が読めない絵になりやすい)。

### M1 検証

1. `npx tsc --noEmit`。
2. デモ画像を読み込み、色調補正を追加 → 「色相」に ♪ → TIME / 強度 1.0。
   再生すると 8 秒かけて色相が一周し、ループ頭で戻る(スクリーンショット2枚で確認)。
3. 色収差の「量」に ♪ → LFO / 強度 0.5。4秒周期でにじみが強弱する。
   Transport の LFO 周期を 1 秒にすると明らかに速くなる。
4. メーターが5本のまま(TIME/LFO のメーターが**増えていない**)こと、
   マッピングの select には TIME/LFO が**増えている**ことを確認。
5. 範囲 0〜4 秒で MP4 書き出し → 動画の先頭と末尾で色相が大きく違う(TIME が効いている)。
6. コンソールエラーなし。

---

## M2: シーンタイムライン

### 設計

「時刻 + プリセット名」の組(シーン)のリストを持ち、シーンモード ON のとき
プレビュー・書き出しのスタックを再生時刻で選ぶ。

- シーンは**プリセット名で参照**する(実体コピーではない)。プリセットは既存機能で
  localStorage に永続化されており、シーンリストも同様に永続化するため、参照方式なら
  リロード後も自然に復元される。参照先プリセットが削除された場合、そのシーンは
  解決時に無視される(後述のフォールバック)。
- 切り替えは**ハードカット**(補間なし)。シーンのプリセットに ♪ マッピングが
  含まれていれば、そのシーンの間も音声反応は従来どおり効く。
- シーンモード ON の間、エフェクトパネルで編集している手動スタックは
  プレビュー・書き出しに**使われない**(パネル上部に注記を出す)。

### src/scenes.ts(新規)

```ts
import { applyPreset, listPresets } from './presets'
import type { EffectInstance } from './store'

export interface Scene {
  id: string          // `sc${連番}` 等ユニークであればよい
  time: number        // 開始秒(リストは常に time 昇順を保つ)
  presetName: string  // presets.ts のプリセット名を参照
}

const KEY = 'designvisual.scenes'

export function loadScenes(): Scene[]   // localStorage から読む。壊れた JSON は [] 扱い。time 昇順ソート
export function saveScenes(scenes: Scene[]): void

// プリセット名 → 実体化済み EffectInstance[] のキャッシュ。
// 毎フレーム applyPreset()(id 再割当てを含むクローン)を呼ぶのを避けるため。
let stackCache = new Map<string, EffectInstance[] | null>()
export function invalidateSceneCache(): void {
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
export function pickScene(scenes: Scene[], t: number): Scene | null

// プレビュー・書き出し共通の入口。シーンモード OFF・シーンなし・プリセット欠落時は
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
```

**罠:** `effectsForPreset` が返す配列はキャッシュされた同一参照を毎フレーム使い回す。
`resolveEffects()` は非破壊(読み取りのみ)なのでこれで問題ない。もし将来シーンの
スタックを UI から直接編集する機能を足すなら、この共有に注意すること。

### store.ts の変更

```ts
// AppState に追加
scenes: Scene[]                 // 初期値 loadScenes()
scenesEnabled: boolean          // 初期値 false
setScenes: (s: Scene[]) => void // time 昇順ソート → saveScenes() → invalidateSceneCache() → set
setScenesEnabled: (v: boolean) => void
```

(import 循環に注意: scenes.ts は store.ts から `EffectInstance` 型を import するが、
store.ts から scenes.ts へは **type import を含めて import しない**。Scene 型は
store では `import type { Scene } from './scenes'` が循環になるため、Scene 型ごと
scenes.ts に置き、store.ts では `import type { Scene } from './scenes'` を使ってよい
——TypeScript の type-only import は実行時循環にならない。値の import
(loadScenes/saveScenes/invalidateSceneCache)も初期化順的に問題ないが、
不安なら store 側の初期値は `[]` にして App.tsx のマウント時 useEffect で
`setScenes(loadScenes())` する方式でもよい。)

### プレビュー・書き出しへの配線(各1行の差し替え)

PreviewCanvas.tsx の rAF ループ:

```ts
const s = useApp.getState()
const stack = resolveStackForTime(s.scenesEnabled, s.scenes, s.effects, audioEngine.currentTime)
const resolved = resolveEffects(stack, audioEngine.signals)
```

export/video.ts のフレームループ(t は既存の `start + i / fps`):

```ts
const s = useApp.getState()
const stack = resolveStackForTime(s.scenesEnabled, s.scenes, s.effects, s.effects, ...)
// ↑ fallback は s.effects。resolveEffects(stack, offlineFrame?.signals ?? EMPTY_SIGNALS)
```

シーンの time と書き出しの t は同じ**オーディオ絶対秒**なので変換は不要
(範囲 2〜5 秒で書き出すとき、t=2..5 でシーンが選ばれる)。

### プリセット変更時のキャッシュ無効化

EffectStackPanel.tsx の `onSavePreset` / `onDeletePreset` の末尾に
`invalidateSceneCache()` を追加する(プリセットを保存し直すとシーンに反映される)。

### UI(EffectStackPanel.tsx にシーンセクション追加)

TextLayerSection と同様の `<details>` セクション「シーン」を panel-head 内
(テキストセクションの下)に追加する:

- 「シーンモード」チェックボックス(`scenesEnabled`)。
- シーン行のリスト。各行: `[time の number 入力(step 0.1, min 0)] [プリセット select] [×]`。
  time 変更時は setScenes で昇順ソートし直す(行が並び替わる)。
- 「+ 現在位置に追加」ボタン: `time = Math.round(audioEngine.currentTime * 10) / 10`、
  presetName = プリセット一覧の先頭(なければ追加不可)。
- プリセットが1つもないときはヒント表示「先にプリセットを保存してください」。
- 参照先プリセットが存在しないシーン行は select を赤枠等で警告表示
  (`.scene-missing` クラス。動作としては無視されるだけ)。
- `scenesEnabled && scenes.length > 0` のとき、スタックリストの先頭に注記:
  「シーンモード中: 下のスタックはプレビュー/書き出しに使われません」。

CSS は `.text-section` に準じたスタイル + シーン行用の小さな追加でよい。

### M2 検証

1. `npx tsc --noEmit`。
2. デモ画像を読み込む。スタックを「ハーフトーン強め」にしてプリセット「A」を保存 →
   スタックを「VHS+ブロックノイズ」に組み替えてプリセット「B」を保存。
3. シーンセクションで 0.0秒=A、4.0秒=B を追加し、シーンモード ON。
   再生するとプレビューが 4 秒で B の絵にハードカットで切り替わり、
   8秒ループの頭で A に戻る(スクリーンショットを 0〜4 秒帯と 4〜8 秒帯で1枚ずつ)。
4. MP4 を書き出し、前半と後半で絵が変わっていることを確認
   (書き出し中の進捗・完走もあわせて確認)。
5. シーンモード OFF → 手動スタック(パネルの内容)に即座に戻る。
6. ページをリロード → シーンリストが復元されている(シーンモードの ON/OFF 状態は
   復元しなくてよい: 初期値 false)。
7. コンソールエラーなし。

---

## Phase 4 完了条件(受け入れチェックリスト)

- [ ] ♪ マッピングの select に TIME / LFO が現れ、TIME で「曲の進行に伴うランプ」、
      LFO で「周期的なうねり」がプレビューできる。LFO 周期は Transport で変更できる
- [ ] メーターは従来の5本のまま(TIME/LFO のメーターは追加されない)
- [ ] TIME / LFO の変化が MP4 書き出しに焼き込まれる(範囲指定時は TIME が範囲基準)
- [ ] シーン(時刻+プリセット)を複数登録でき、再生時刻に応じてプレビューの
      スタックが切り替わる。書き出しにも同じタイミングで焼き込まれる
- [ ] シーンリストがリロード後も残る。参照先プリセットを消したシーンは無視される
      (クラッシュしない)
- [ ] シーンモード OFF では従来と完全に同じ挙動
- [ ] `npx tsc --noEmit` が通り、コンソールエラーがゼロ
- [ ] REQUIREMENTS.md に Phase 4 の節(または 3.3/3.5 への追記)で状況を記録する

## 既知の制約(実装しないが把握しておく)

- シーンの切り替えはハードカットのみ。クロスフェードは、同一構成のスタック間での
  パラメータ補間として将来検討(案Cの一部)。
- シーンは Undo/Redo の対象外(Undo 対象はエフェクトスタックのみ、Phase 3 と同じ)。
- シーンモード中にパネルでスタックを編集しても書き出しには反映されない
  (反映するには編集後にプリセットを保存し直す)。
- TIME はプレビューで書き出し範囲外を再生している間、0 または 1 に張り付く(仕様)。
- LFO の周期はグローバル1系統。マッピングごとの周期・波形(三角波・矩形波)は将来検討。
- フィードバック/スリットスキャン系エフェクトはシーン切り替え直後、前シーンの
  最終出力(u_prev)を数フレーム引きずる(蓄積系の性質上の仕様。気になる場合は
  切り替え時刻に `resetFeedback()` を呼ぶ拡張を検討)。
