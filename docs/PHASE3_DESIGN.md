# Phase 3 詳細設計書 — ビート検出・ビジュアライザレイヤー・磨き込み

**対象読者:** このリポジトリを初めて見る実装エージェント。先に [CLAUDE.md](../CLAUDE.md) を読むこと。
**前提:** Phase 1(画像 + PNG + 音声マッピング)と Phase 2(動画 + MP4 書き出し + プリセット、
[PHASE2_DESIGN.md](PHASE2_DESIGN.md))は実装済みで動作している。
**進め方:** マイルストーン M1→M7 を順に実装する。**各マイルストーンの終わりに必ず
`npx tsc --noEmit` と、ブラウザでの検証手順を実行してから次に進む。**

検証時の注意(CLAUDE.md「ハマりどころ」より特に重要なもの):

- ブラウザコンソールから**新規モジュールパスの動的 import をしない**(Vite の再バンドルで
  暗黙のフルリロードが起き、module-scope シングルトンが分裂する)。新しいファイルを追加した
  直後に console で検証したい場合は、サーバー再起動 → フルリロード後に行う。
  基本は UI 操作(ボタン・スライダー)で検証する。
- タブ非表示だと rAF が止まる。「クリック後に N 秒待って様子を見る」タイプの検証は
  スクリーンショットではなくコンソールログ・store の状態で確認する。

## スコープ

| # | 内容 | 優先度 |
|---|------|--------|
| M1 | 追加エフェクト4種(ポスタライズ / ピクセレート / ブロックノイズ / スリットスキャン) | 高 |
| M2 | ビート検出 → 5番目のシグナル `beat`(プレビュー・書き出し両対応) | 高 |
| M3 | 描画系ビジュアライザ(スペクトラムバー / 波形)をエフェクトとして追加 | 高 |
| M4 | コンポーズパス: テキストレイヤー + ジェネラティブ背景 + cover-fit 基盤 | 中 |
| M5 | 出力アスペクトプリセット(1920×1080 / 1080×1080 / 1080×1920 / 4K)+ 書き出し範囲指定 | 中 |
| M6 | Undo / Redo + ランダマイズ | 中 |
| M7 | 公開準備(ビルド確認・タイトル/favicon・未対応ブラウザ警告) | 任意 |

**やらないこと:** ライブ入力(マイク/VJ)、タイムライン編集、モバイル対応、アカウント/共有、
WebCodecs VideoDecoder による書き出し高速化(引き続き seek ベースでよい)、複数テキストレイヤー。

**設計の核となる判断(全体に効くもの):**

1. **ビートは5番目の `SignalKey` にする。** 既存のマッピング UI・メーター・resolveEffects は
   `SIGNAL_LABELS` を走査して自動生成されるため、型を広げるだけで UI に「BEAT」が現れる。
   専用のトリガー UI は作らない。
2. **ビジュアライザは「エフェクト」として実装する。** レイヤーシステムは導入しない。
   FFT データを 256×2 のテクスチャ(`u_fft`)として全シェーダーに渡し、スペクトラムバー等は
   スタックに積む通常のエフェクトにする(画像の上に描画するフラグメントシェーダー)。
3. **テキスト・クロップは「コンポーズパス」として実装する。** レンダラーがチェーン先頭に
   内部パスを暗黙挿入し、(a) ソースアスペクト→出力アスペクトの cover-fit クロップ、
   (b) テキストオーバーレイ合成を行う。エフェクトスタックの UI には現れない。

## 変更ファイル一覧(全体像)

| ファイル | 変更 | 内容 |
|---------|------|------|
| `src/effects/index.ts` | 変更 | M1 の4種 + M3 の2種(spectrum / waveform)を追加 |
| `src/audio/engine.ts` | 変更 | `beat` シグナル、`BeatDetector`(共有)、ビジュアライザ用 256bin データ |
| `src/audio/offline.ts` | 変更 | beat 対応 + フレームごとの FFT/波形データを返すよう拡張 |
| `src/gl/renderer.ts` | 変更 | `u_fft` テクスチャ、`u_overlay` + コンポーズパス、`setSpectrum` / `setOverlay` / `setOutputAspect` |
| `src/store.ts` | 変更 | textLayer / exportSize / exportRange / history(undo・redo) |
| `src/text.ts` | 新規 | テキストレイヤーの Canvas 描画 |
| `src/randomize.ts` | 新規 | ランダムスタック生成 |
| `src/demo.ts` | 変更 | ジェネラティブ背景 `makeGenerativeImage(seed)` 追加 |
| `src/export/video.ts` | 変更 | 範囲・固定解像度対応、offline.ts の新戻り値対応 |
| `src/App.tsx` | 変更 | アスペクトプリセット select、ジェネ背景ボタン、Undo/Redo ショートカット |
| `src/components/EffectStackPanel.tsx` | 変更 | テキストセクション、🎲 ランダムボタン、Undo/Redo ボタン |
| `src/components/Transport.tsx` | 変更 | 書き出し範囲(開始/終了秒)入力。メーターは自動で5本になる |
| `src/components/PreviewCanvas.tsx` | 変更 | 毎フレーム `setSpectrum`、出力アスペクトへの追従 |

---

## M1: 追加エフェクト4種

`src/effects/index.ts` に追加し、`EFFECTS` と `EFFECT_ORDER` 末尾に
`'posterize', 'pixelate', 'blocknoise', 'slitscan'` を登録するだけ(CLAUDE.md の3ステップ)。

**ポスタライズ(label: ポスタライズ)**

```glsl
uniform float u_levels; // 色数 2..16 def 4 step 1
uniform float u_mix;    // ミックス 0..1 def 1
void main() {
  vec4 c = texture(u_tex, v_uv);
  float n = max(u_levels - 1.0, 1.0);
  vec3 p = floor(c.rgb * n + 0.5) / n;
  outColor = vec4(mix(c.rgb, p, u_mix), c.a);
}
```

**ピクセレート(label: ピクセレート)** — セル数は高さ基準で解像度非依存。

```glsl
uniform float u_cells; // セル数 8..300 def 60
void main() {
  float cell = max(u_resolution.y / u_cells, 1.0);
  vec2 p = (floor(gl_FragCoord.xy / cell) + 0.5) * cell;
  outColor = texture(u_tex, clamp(p / u_resolution, 0.0, 1.0));
}
```

**ブロックノイズ(label: ブロックノイズ)** — 行ブロック単位でランダムに横ずれ+チャンネルずれ。

```glsl
uniform float u_amount; // 発生率 0..1 def 0.3
uniform float u_blocks; // ブロック数 4..80 def 24
uniform float u_shift;  // ずらし量 0..1 def 0.5
float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
void main() {
  float t = floor(u_time * 12.0);
  float block = floor(v_uv.y * u_blocks);
  float r = hash(vec2(block, t));
  vec2 uv = v_uv;
  if (r < u_amount) {
    float off = (hash(vec2(block, t + 37.0)) - 0.5) * u_shift * 0.4;
    uv.x = clamp(uv.x + off, 0.0, 1.0);
    // ずれたブロックは色チャンネルも分離させるとデータモッシュ感が出る
    float co = off * 0.3;
    outColor = vec4(
      texture(u_tex, clamp(uv + vec2(co, 0.0), 0.0, 1.0)).r,
      texture(u_tex, uv).g,
      texture(u_tex, clamp(uv - vec2(co, 0.0), 0.0, 1.0)).b,
      1.0);
    return;
  }
  outColor = texture(u_tex, uv);
}
```

**スリットスキャン(label: スリットスキャン)** — `u_prev`(前フレーム最終出力)を使う。
移動する帯の内側だけ現在フレームで更新し、外側は前フレームを保持する
(帯が一巡すると画面全体が「時間のずれた縞」になる)。

```glsl
uniform float u_speed; // 速度 0.05..2 def 0.3(1で毎秒1往復)
uniform float u_width; // 帯の幅 0.01..0.5 def 0.06
uniform float u_mix;   // ミックス 0..1 def 1
void main() {
  vec4 cur = texture(u_tex, v_uv);
  vec4 prev = texture(u_prev, v_uv);
  float slit = fract(u_time * u_speed);
  float d = abs(v_uv.y - slit);
  d = min(d, 1.0 - d); // 上下ループ
  float fresh = 1.0 - smoothstep(u_width * 0.5, u_width, d);
  vec4 frozen = mix(prev, cur, fresh);
  outColor = mix(cur, frozen, u_mix);
}
```

注意: `u_prev` は「前フレームの**チェーン最終出力**」なので、スリットスキャンの後段に
重いエフェクトを積むとその結果ごと凍結される(仕様として許容。フィードバックと同じ性質)。

### M1 検証

1. `npx tsc --noEmit`。
2. デモ画像で4種を1つずつ追加し、スクリーンショットで効果を確認
   (スリットスキャンは静止画では変化が見えにくいので、ディスプレイスを上段に置いて
   動きを作ってから確認する)。
3. エフェクト選択 select に4種が並ぶ。コンソールエラーなし。

---

## M2: ビート検出(`beat` シグナル)

### 設計

低域エネルギーの「直近平均に対する瞬間値の突出」でキックを検出し、検出時に 1 へ跳ね、
半減期で減衰するエンベロープを `signals.beat` として公開する。
プレビュー(60fps 前提)と書き出し(任意 fps)で**同じ検出器クラスを共有**する。

### engine.ts への追加

```ts
export type SignalKey = 'low' | 'mid' | 'high' | 'level' | 'beat'   // 変更

export const SIGNAL_LABELS: Record<SignalKey, string> = {
  low: 'LOW', mid: 'MID', high: 'HIGH', level: 'VOL', beat: 'BEAT', // 変更
}

// ビート検出定数(秒単位で定義し、fps に依存させない)
export const BEAT_SENSITIVITY = 1.35   // 直近平均の何倍で発火するか
export const BEAT_HISTORY_SEC = 0.7    // 平均を取る窓
export const BEAT_MIN_INTERVAL = 0.25  // 最短発火間隔(= BPM 240 上限)
export const BEAT_HALFLIFE = 0.12      // エンベロープ半減期

export class BeatDetector {
  private history: number[] = []
  private env = 0
  private sinceLast = Infinity

  // lowRaw: スムージング前の低域値(0..1)。dt: 前回からの経過秒。返り値: エンベロープ 0..1
  update(lowRaw: number, dt: number): number {
    const maxLen = Math.max(Math.round(BEAT_HISTORY_SEC / Math.max(dt, 1e-3)), 4)
    this.history.push(lowRaw)
    while (this.history.length > maxLen) this.history.shift()
    const mean = this.history.reduce((a, b) => a + b, 0) / this.history.length
    this.sinceLast += dt
    if (
      this.history.length >= 4 &&
      lowRaw > mean * BEAT_SENSITIVITY &&
      lowRaw > 0.15 &&
      this.sinceLast >= BEAT_MIN_INTERVAL
    ) {
      this.env = 1
      this.sinceLast = 0
    } else {
      this.env *= Math.pow(0.5, dt / BEAT_HALFLIFE)
    }
    return this.env
  }
}
```

`AudioEngine.update()` の変更点:

- メンバに `private beatDetector = new BeatDetector()` と `private lastUpdate = 0` を追加。
- `update()` 内で `dt = (performance.now() - lastUpdate) / 1000`(初回・停止明けは 1/60 に
  クランプ: `dt = Math.min(Math.max(dt, 1/240), 1/15)`)。
- **重要:** BeatDetector には ATTACK/RELEASE スムージング**前**の生の低域値
  (`target.low`)を渡す。スムージング後だと立ち上がりが鈍って検出できない。
- `signals.beat = this.beatDetector.update(target.low, dt)`。beat には ATTACK/RELEASE
  スムージングを**適用しない**(エンベロープ自体が時間特性を持つため)。
  → 既存のスムージングループは `beat` をスキップすること。
- 非再生時の減衰ループ(`signals[k] *= 0.9`)は beat にもそのまま効いてよい。

### offline.ts の変更

`computeOfflineSignals` 内で同じ `BeatDetector` を使う(`dt = 1 / fps` 固定)。
フレームループで ATTACK/RELEASE を適用する前の生の `target.low` を渡し、
`signals.beat` に代入する(こちらもスムージング対象外)。
`FrameSignals = Record<SignalKey, number>` なので型が自動的に beat を要求する。

### UI への影響(コード変更ほぼ不要)

- マッピングの select(EffectStackPanel)とメーター(Transport)は `SIGNAL_LABELS` を
  走査しているため、自動的に BEAT が現れ、メーターが5本になる。CSS 調整は不要のはず。

### M2 検証

1. `npx tsc --noEmit`。
2. デモ画像を読み込み、色収差の「量」に ♪ → BEAT / 強度 0.8 を設定。
   デモビート(112BPM ≒ 0.54秒間隔)に合わせて色収差がキックごとに「パルス」すれば成功
   (low マッピングとの違い: ベースラインでは反応せずキックだけに反応し、減衰が速い)。
3. BEAT メーターがキックのたびに跳ねて素早く減衰する。
4. MP4 を書き出し、ダウンロードした動画でもパルスが焼き込まれている(目視)。
5. コンソールエラーなし。

---

## M3: ビジュアライザエフェクト(スペクトラム / 波形)

### 設計: FFT テクスチャ `u_fft`

毎フレームの周波数・波形データを **256×2 の R8 テクスチャ**として全シェーダーに渡す。

- 行 0(v=0.25): スペクトラム。x=0..1 が対数スケールの周波数軸(30Hz〜12kHz)、値 0..1。
- 行 1(v=0.75): 波形。x=0..1 が時間軸、値 0.5 が無音中心。

### engine.ts への追加

```ts
export const VIZ_BINS = 256
export const VIZ_MIN_HZ = 30
export const VIZ_MAX_HZ = 12000

// 毎フレーム update() の最後で埋める公開バッファ(512 bytes = スペクトラム256 + 波形256)
readonly vizData = new Uint8Array(VIZ_BINS * 2)
```

`update()` の末尾で:

```ts
const nyquist = this.ctx.sampleRate / 2
for (let i = 0; i < VIZ_BINS; i++) {
  // 対数スケール: i → 周波数 → FFT ビン
  const hz = VIZ_MIN_HZ * Math.pow(VIZ_MAX_HZ / VIZ_MIN_HZ, i / (VIZ_BINS - 1))
  const bin = Math.min(Math.round((hz / nyquist) * this.freq.length), this.freq.length - 1)
  this.vizData[i] = this.freq[bin]
  // 波形: 2048 サンプルを 256 に間引き
  this.vizData[VIZ_BINS + i] = this.wave[Math.floor((i / VIZ_BINS) * this.wave.length)]
}
```

非再生時はゼロで埋めず、`vizData` を毎フレーム 0.9 倍で減衰させる(視覚的に自然)。
Uint8Array なので `this.vizData[i] = Math.floor(this.vizData[i] * 0.9)` でよい。

### renderer.ts への追加

- HEADER に `uniform sampler2D u_fft;` を追加。
- コンストラクタで 256×2 の R8 テクスチャを作成(黒で初期化):
  ```ts
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 256, 2, 0, gl.RED, gl.UNSIGNED_BYTE, null)
  ```
  フィルタ LINEAR / ラップ CLAMP(setTexParams を流用)。
- `setSpectrum(data: Uint8Array)`(512 bytes 前提)で `texSubImage2D` により毎フレーム更新:
  ```ts
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 2, gl.RED, gl.UNSIGNED_BYTE, data)
  ```
  (アップロード後 `UNPACK_ALIGNMENT` を 4 に戻す)
- `runPass` で texture unit 2 に u_fft をバインドし `uniform1i(u_fft, 2)`。

### PreviewCanvas / export の配線

- PreviewCanvas の rAF ループ: `audioEngine.update()` の直後に
  `renderer.setSpectrum(audioEngine.vizData)`。
- offline.ts: `computeOfflineSignals` を **`computeOfflineFrames`** にリネームし、戻り値を
  ```ts
  export interface OfflineFrame { signals: FrameSignals; viz: Uint8Array /* 512 bytes */ }
  export function computeOfflineFrames(...): OfflineFrame[]
  ```
  に変更する。viz の作り方はリアルタイム側と同じ対数マッピング
  (スペクトラム値は既存の dB→byte 換算 `(db+100)/70*255` をビン単位で使う。
  波形は窓の中央 256 サンプル前後を間引き、`s * 127 + 128` をクランプ)。
- export/video.ts: フレームループ内で `renderer.setSpectrum(frames[i].viz)` を
  `renderToPixels` の直前に呼ぶ。`resolveEffects` には `frames[i].signals` を渡す
  (呼び出し箇所のリネーム対応を忘れない)。

### エフェクト定義2種(effects/index.ts)

シェーダー内で使う HSV→RGB 変換(両エフェクトの frag 冒頭にコピーして良い):

```glsl
vec3 hsv2rgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}
```

**スペクトラムバー(type: `spectrum`, label: スペクトラム)**

```glsl
uniform float u_bars;    // バー本数 8..128 def 48 step 1
uniform float u_height;  // 高さ 0..1 def 0.4
uniform float u_opacity; // 不透明度 0..1 def 0.9
uniform float u_hue;     // 色相 0..360 def 40 step 1
void main() {
  vec4 c = texture(u_tex, v_uv);
  float bar = (floor(v_uv.x * u_bars) + 0.5) / u_bars;
  float v = texture(u_fft, vec2(bar, 0.25)).r;
  float h = v * u_height;
  float gap = step(0.08, fract(v_uv.x * u_bars)) * step(fract(v_uv.x * u_bars), 0.92);
  float on = step(v_uv.y, h) * gap;
  vec3 col = hsv2rgb(vec3(u_hue / 360.0, 0.75, 1.0));
  outColor = vec4(mix(c.rgb, col, on * u_opacity), c.a);
}
```

(バーは画面下端から伸びる。`v_uv.y` は下が 0 なので `step(v_uv.y, h)` で下から。)

**波形(type: `waveform`, label: 波形)**

```glsl
uniform float u_pos;     // 縦位置 0..1 def 0.5
uniform float u_height;  // 振幅 0..1 def 0.25
uniform float u_thick;   // 太さ 0.002..0.05 def 0.01
uniform float u_opacity; // 不透明度 0..1 def 0.9
uniform float u_hue;     // 色相 0..360 def 40 step 1
void main() {
  vec4 c = texture(u_tex, v_uv);
  float w = texture(u_fft, vec2(v_uv.x, 0.75)).r;      // 0..1(0.5 中心)
  float y = u_pos + (w - 0.5) * u_height * 2.0;
  float line = 1.0 - smoothstep(u_thick * 0.5, u_thick, abs(v_uv.y - y));
  vec3 col = hsv2rgb(vec3(u_hue / 360.0, 0.75, 1.0));
  outColor = vec4(mix(c.rgb, col, line * u_opacity), c.a);
}
```

`EFFECT_ORDER` 末尾に `'spectrum', 'waveform'` を登録。

### M3 検証

1. `npx tsc --noEmit`。
2. デモ画像+再生中にスペクトラムを追加 → 画面下部にバーが立ち、音に合わせて上下する。
   波形を追加 → 中央に波形線が揺れる。停止すると両方ゆっくり沈む。
3. スペクトラムを重ねたまま MP4 書き出し → 動画にバーの動きが焼き込まれている。
4. コンソールエラーなし(特に `texSubImage2D` のサイズ不一致エラーに注意)。

---

## M4: コンポーズパス(テキストレイヤー + ジェネラティブ背景 + cover-fit)

### 4-1. renderer.ts: 内部コンポーズパス

チェーン先頭に暗黙挿入する内部パス `_compose` を追加する。ユーザーのエフェクトとは別扱いで、
`u_<key>` 自動ユニフォーム機構には乗せず専用メソッドでセットする。

```glsl
// HEADER に uniform sampler2D u_overlay; を追加(texture unit 3)
// _compose 専用 frag:
uniform float u_srcAspect;
uniform float u_dstAspect;
uniform float u_hasOverlay;
void main() {
  vec2 uv = v_uv;
  // cover-fit: 出力より横長のソースは左右を、縦長のソースは上下をクロップ
  if (u_srcAspect > u_dstAspect) {
    uv.x = 0.5 + (uv.x - 0.5) * (u_dstAspect / u_srcAspect);
  } else {
    uv.y = 0.5 + (uv.y - 0.5) * (u_srcAspect / u_dstAspect);
  }
  vec4 c = texture(u_tex, clamp(uv, 0.0, 1.0));
  if (u_hasOverlay > 0.5) {
    vec4 o = texture(u_overlay, v_uv);   // オーバーレイは出力座標系のまま
    c.rgb = mix(c.rgb, o.rgb, o.a);
  }
  outColor = c;
}
```

レンダラーの追加 API:

```ts
setOverlay(canvas: HTMLCanvasElement | null): void
// canvas を u_overlay テクスチャへアップロード(UNPACK_FLIP_Y true、既存 setSource と同様)。
// null でオーバーレイなし。テクスチャは使い回し(サイズ変更時のみ再確保)。
```

`runChain` の変更: `needsCompose = hasOverlay || |srcAspect - dstAspect| > 0.005` のとき、
最初のパスとして `_compose` を実行して FBO に落とし、それをチェーンの入力にする
(エフェクト0個+compose ありでも成立するよう、既存の「空なら copy」分岐と統合する)。
dstAspect は `w / h`(renderToScreen / renderToPixels の引数から計算)、
srcAspect は `srcW / srcH`。

**罠:** compose も FBO を1枚消費するため、ピンポン2枚と compose の書き先が衝突しないよう
compose 専用 FBO(第4の FBO メンバ)を持つこと。既存の `fbos[i%2]` の交互構造は変えない。

### 4-2. テキストレイヤー

store に追加:

```ts
export interface TextLayer {
  enabled: boolean
  text: string        // \n で複数行
  size: number        // 高さ比 0.02..0.4 def 0.12
  color: string       // '#f2ead8'
  x: number           // 0..1 def 0.5(中央)
  y: number           // 0..1 def 0.5
}
// AppState: textLayer: TextLayer | null / setTextLayer(t: TextLayer | null)
```

`src/text.ts`(新規):

```ts
// aspect = 出力アスペクト比。2048×(2048/aspect) の Canvas に描いて返す。
export function renderTextCanvas(layer: TextLayer, aspect: number): HTMLCanvasElement
```

- `font = '600 ${size * H}px "Futura", "Avenir Next", "Hiragino Sans", sans-serif'`、
  `textAlign = 'center'`、行間 1.2、`(x*W, y*H)` 中心に複数行を描く。
- うっすら影(`shadowBlur = size*H*0.06, shadowColor = 'rgba(0,0,0,0.5)'`)を付けると
  どんな背景でも読める。

配線(App.tsx の useEffect):

```ts
// textLayer か出力アスペクトが変わったときだけ再描画してアップロード(毎フレームではない)
useEffect(() => {
  const r = rendererRef.current
  if (!r) return
  if (textLayer?.enabled && textLayer.text.trim()) {
    r.setOverlay(renderTextCanvas(textLayer, currentOutputAspect))
  } else {
    r.setOverlay(null)
  }
}, [textLayer, exportSize])
```

UI: EffectStackPanel の panel-head の下に折りたたみセクション「テキスト」を追加
(ON チェック / textarea / サイズ / 色 `<input type="color">` / X / Y スライダー)。
プリセットには**含めない**(スコープ外、既存 Preset 型を変えない)。

### 4-3. ジェネラティブ背景

`src/demo.ts` に追加:

```ts
// シード付き乱数(mulberry32)で毎回違う背景を生成する
export function makeGenerativeImage(seed: number): HTMLCanvasElement
```

- mulberry32 実装(4行)を同ファイルに書く。
- 1600×1000。ダーク系グラデ背景 + パレット(#e8b04b / #e8743a / #3a6ee8 / #8a4be8 / #4be8a0
  から 2〜4 色)のオーブを 3〜7 個 + 大きめの円/矩形を 1〜2 個。makeDemoImage の構造を流用。
- App.tsx ヘッダーに「ジェネ背景」ボタン: `makeGenerativeImage(Date.now() % 100000)` →
  `setImageSource()` → `renderer.setSource(...)` → `patch({ sourceName: 'ジェネ背景 #<seed>' ... })`。
  連打で次々に切り替わる。

### M4 検証

1. `npx tsc --noEmit`。
2. 「ジェネ背景」を数回クリック → 毎回違う背景が出る。
3. テキストセクションで「SOUND\n& VISION」を入力 → プレビュー中央に表示。
   位置・サイズ・色スライダーが即時反映。エフェクト(グレイン等)がテキストの**上に**かかる
   (コンポーズはチェーン先頭なので、テキストにもエフェクトがかかるのが正しい)。
4. PNG 書き出しにテキストが入っている。
5. コンソールエラーなし。ウィンドウリサイズで崩れない。

---

## M5: 出力アスペクトプリセット + 書き出し範囲

### 5-1. アスペクトプリセット

store に追加:

```ts
// null = ソースサイズ(従来動作)。指定時は固定解像度に cover-fit クロップ。
export interface ExportSize { w: number; h: number; label: string }
// AppState: exportSize: ExportSize | null
export const EXPORT_SIZES: ExportSize[] = [
  { w: 1920, h: 1080, label: '1920×1080 (YouTube)' },
  { w: 1080, h: 1080, label: '1080×1080 (正方形)' },
  { w: 1080, h: 1920, label: '1080×1920 (縦型)' },
  { w: 3840, h: 2160, label: '3840×2160 (4K)' },
]
```

- App.tsx: 既存の「元サイズ / 高さ1080 / 高さ2160」select を
  「元サイズ / EXPORT_SIZES」に置き換える(exportH ローカル state を廃止し store へ)。
- **プレビューも選択アスペクトに追従させる**(プレビュー=書き出しの見た目一致という品質要件):
  PreviewCanvas のアスペクト計算を
  `exportSize ? exportSize.w / exportSize.h : renderer.srcW / renderer.srcH` に変更。
  クロップは M4 のコンポーズパスが自動で行うため、他の変更は不要。
- exportPNG / exportMP4: `exportSize` があれば `w = exportSize.w, h = exportSize.h`
  (偶数丸めは維持)。なければ従来どおりソースサイズ。

### 5-2. 書き出し範囲

- store: `exportRange: { start: number; end: number } | null`(null = 全体)。
- Transport の右側(メーターの左)に小さく `範囲 [start] 〜 [end] 秒` の
  `<input type="number" step={0.1}>` を2つ。オーディオ未読み込み時は disabled。
  onChange で `0 <= start < end <= duration` にクランプしてから patch。
  オーディオを新しく読み込んだら null にリセット。
- exportMP4 呼び出し: `start: range?.start ?? 0, end: range?.end ?? audioEngine.duration`。
  export/video.ts 側は既に start/end を受けるので変更最小(computeOfflineFrames と
  encodeAudio に正しく渡っていることを確認)。

### M5 検証

1. `npx tsc --noEmit`。
2. 1080×1920(縦型)を選ぶ → プレビューが縦長になり、ソースの左右がクロップされる。
   PNG 書き出しも 1080×1920 になっている。
3. 範囲を 2〜5 秒にして MP4 書き出し → 3秒・音声付きの動画ができる。
4. 「元サイズ」に戻すと従来と同じ挙動。コンソールエラーなし。

---

## M6: Undo / Redo + ランダマイズ

### 6-1. Undo / Redo(エフェクトスタックのみが対象)

store の実装方針(zundo 等のライブラリは追加しない):

```ts
// store.ts 内、ストア外のモジュール変数として
let past: EffectInstance[][] = []
let future: EffectInstance[][] = []
let lastPushAt = 0
let lastPushKey = ''

// 各ミューテーション(addEffect/removeEffect/moveEffect/toggleEffect/setParam/
// setMapping/setEffects)の先頭で snapshot(key) を呼ぶ:
function snapshot(key: string, current: EffectInstance[]) {
  const now = Date.now()
  // スライダードラッグ対策: 同一パラメータへの連続変更(500ms以内)は最初の1回だけ積む
  if (key === lastPushKey && now - lastPushAt < 500) return
  past.push(structuredClone(current))
  if (past.length > 50) past.shift()
  future = []
  lastPushAt = now
  lastPushKey = key
}
// setParam の key は `param:${id}:${key}`、setMapping は `map:${id}:${key}`、
// 構造操作(add/remove/move/toggle/setEffects)は毎回ユニーク(coalesce しない)
```

- AppState に `undo(): void` / `redo(): void` / `canUndo: boolean` / `canRedo: boolean` を追加
  (canUndo/canRedo は undo/redo/snapshot のたびに patch で更新する)。
- undo: `future.unshift(clone(現在)); effects = past.pop()`。redo は逆。
- キーボード: App.tsx の useEffect で `keydown` を購読。
  `(e.metaKey || e.ctrlKey) && e.key === 'z'` → shiftKey なら redo、なければ undo。
  `e.target` が input / textarea / select のときは無視。preventDefault する。
- UI: EffectStackPanel の add-row に「↩︎」「↪︎」ボタン(canUndo/canRedo で disabled)。

**罠:** `structuredClone` を使うこと(スプレッドでは params/mappings が共有され、
undo 後にスライダーを動かすと履歴側まで書き換わる)。

### 6-2. ランダマイズ

`src/randomize.ts`(新規):

```ts
import { createEffect, type EffectInstance } from './store'
import type { SignalKey } from './audio/engine'

const POOL = ['grain', 'halftone', 'chroma', 'vhs', 'displace', 'pixelsort',
  'feedback', 'posterize', 'pixelate', 'blocknoise', 'slitscan', 'vignette']
// 全レンジだと壊れた絵になりやすいパラメータは上限を絞る(key は `${type}.${param}`)
const MAX_OVERRIDE: Record<string, number> = {
  'displace.amount': 0.4, 'chroma.amount': 0.5, 'grain.amount': 0.5,
  'blocknoise.amount': 0.5, 'feedback.amount': 0.85, 'pixelate.cells': 120,
}
export function randomizeStack(): EffectInstance[]
```

- 2〜4 個をプールから重複なしで選ぶ。ただし `feedback` と `slitscan` は
  どちらか1つまで(両方積むと画面が固まって見えがち)。
- 各パラメータ: `min + (max - min) * Math.random()`、MAX_OVERRIDE があればクランプ。
  step=1 のパラメータは丸める。
- ランダムに 1〜2 個のパラメータへマッピングを付ける:
  signal は `['low','mid','high','level','beat']` から、amount は `0.3 + 0.5 * Math.random()`。
- UI: EffectStackPanel に「🎲 ランダム」ボタン → `setEffects(randomizeStack())`
  (setEffects が snapshot を積むので Undo で戻れる)。

### M6 検証

1. `npx tsc --noEmit`。
2. エフェクトを追加→パラメータ変更→削除、と操作して Cmd+Z で1段ずつ戻り、
   Shift+Cmd+Z でやり直せる。スライダーを連続ドラッグしても Undo 1回でドラッグ前に戻る。
3. 🎲 を連打すると毎回違うスタックになり、破綻した真っ黒/真っ白の絵になりにくい。
   Undo でランダム前に戻る。
4. コンソールエラーなし。

---

## M7(任意): 公開準備

1. `index.html`: `<title>DesignVisual — Audio Reactive Visual Tool</title>`、
   `<meta name="description">`、絵文字 favicon
   (`<link rel="icon" href="data:image/svg+xml,...">` で 🎛 等)。
2. 未対応ブラウザ警告: App 初回マウント時に `typeof VideoEncoder === 'undefined'` なら
   ヘッダー下に非モーダルの注意バー(「このブラウザでは MP4 書き出しが使えません。
   プレビューと PNG は利用できます」)。
3. ビルド確認: `export PATH="$HOME/.local/node/bin:$PATH" && npm run build` が通り、
   `npx vite preview` で本番ビルドが動く(デモ素材→再生→PNG まで)。
4. ホスティング(GitHub Pages / Cloudflare Pages)は**ユーザーの判断待ち**。
   勝手にデプロイ・リポジトリ公開をしないこと。

---

## Phase 3 完了条件(受け入れチェックリスト)

- [x] ポスタライズ / ピクセレート / ブロックノイズ / スリットスキャンが追加され、効果が見える
- [x] BEAT シグナルがマッピング先として選べ、キックに同期してパラメータがパルスする。
      メーターが5本になり、MP4 書き出しにもビート反応が焼き込まれる
      (検証時、デモ音源のベースがキックからオフビートで鳴っていたため誤検出する不具合を
      発見・修正。詳細は CLAUDE.md のハマりどころ参照)
- [x] スペクトラムバーと波形をスタックに積むと音に合わせて描画され、書き出しにも入る
- [x] テキストレイヤーが表示・調整でき、PNG / MP4 に入る。ジェネ背景ボタンで背景が生成される
- [x] アスペクトプリセット選択でプレビューと書き出しが同じクロップになる。
      書き出し範囲(開始/終了秒)を指定した長さの MP4 ができる
- [x] Undo / Redo(ボタン + Cmd/Ctrl+Z)とランダマイズが動く。
      スライダードラッグが1操作として undo される(coalesce ロジックはコードレビューで確認、
      実機の連続ドラッグでの体感確認は未実施)
- [x] `npx tsc --noEmit` が通り、コンソールエラーがゼロ
- [x] REQUIREMENTS.md の該当項目(AV-4 / AV-5 / IN-4 / IN-5 / EX-3 / EX-5 / PJ-2 / PJ-3、
      エフェクト一覧)に状況を追記して更新する

## 既知の制約(実装しないが把握しておく)

- ビート検出は低域エネルギーの単純な突出検出。4つ打ち以外(ブレイクビーツ、生ドラム)では
  取りこぼし・誤検出があり得る。感度定数は engine.ts に集約してあるので調整はそこで。
- ビジュアライザの色は色相1軸のみ(HSV固定S/V)。グラデーションや複数色は将来課題。
- テキストは1レイヤーのみ。フォント選択・縁取り・回転は未対応。
- アスペクトプリセット使用時、テキストオーバーレイは出力アスペクトで再描画されるが、
  ソース映像は中央 cover クロップ固定(クロップ位置の調整 UI はない)。
- Undo 対象はエフェクトスタックのみ。テキストレイヤー・書き出し設定は履歴に入らない。
