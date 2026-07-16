# Phase 2 詳細設計書 — 動画対応と MP4 書き出し

**対象読者:** このリポジトリを初めて見る実装エージェント。先に [CLAUDE.md](../CLAUDE.md) を読むこと。
**前提:** Phase 1(画像+PNG書き出し+音声マッピング)は実装済みで動作している。
**進め方:** マイルストーン M1→M6 を順に実装する。**各マイルストーンの終わりに必ず
`npx tsc --noEmit` と、ブラウザでの検証手順を実行してから次に進む。**

## スコープ

| # | 内容 | 優先度 |
|---|------|--------|
| M1 | 動画素材の読み込み・ループ再生・エフェクト適用(プレビュー) | 必須 |
| M2 | レンダラーの前フレーム機構 + 新エフェクト4種(VHS/ディスプレイス/ピクセルソート/フィードバック) | 必須 |
| M3 | オフライン信号解析(書き出し用の音声→シグナル変換) | 必須 |
| M4 | MP4 書き出し(WebCodecs + mp4-muxer、進捗表示・キャンセル) | 必須 |
| M5 | プリセット保存 / 読み込み | 中 |
| M6 | 書き出し範囲(開始/終了秒)の指定 | 低(任意) |

**やらないこと:** タイムライン編集、動画自体の音声トラック利用(動画は常にミュート)、
Safari/Firefox 対応(MP4 書き出しは Chrome/Edge 前提)、モバイル対応。

## 変更ファイル一覧(全体像)

| ファイル | 変更 | 内容 |
|---------|------|------|
| `src/gl/renderer.ts` | 変更 | `uploadVideoFrame()` 追加、前フレーム(u_prev)機構、最終パスの FBO 化 |
| `src/effects/index.ts` | 変更 | エフェクト4種追加、`needsPrev` フラグ追加 |
| `src/source.ts` | 新規 | 動画/画像ソースの管理(video 要素の保持) |
| `src/audio/engine.ts` | 変更 | 解析定数(帯域・ゲイン・スムージング)を export に切り出し |
| `src/audio/offline.ts` | 新規 | AudioBuffer から全フレーム分のシグナルを事前計算 |
| `src/export/video.ts` | 新規 | MP4 書き出し本体 |
| `src/presets.ts` | 新規 | プリセットの localStorage 保存/読み込み |
| `src/demo.ts` | 変更 | デモ動画生成 `makeDemoVideo()` 追加 |
| `src/App.tsx` | 変更 | 動画読み込み、MP4ボタン、進捗バー、プリセットUI呼び出し |
| `src/components/PreviewCanvas.tsx` | 変更 | 動画フレームの毎フレームアップロード、書き出し中の描画停止 |
| `src/components/EffectStackPanel.tsx` | 変更 | プリセットUI |
| `src/store.ts` | 変更 | `sourceKind`, `exporting`, `exportProgress` 追加 |
| `package.json` | 変更 | `mp4-muxer` 追加 |

---

## M1: 動画ソース対応(プレビュー)

### 設計

動画は `<video>` 要素で再生し、**毎フレーム** WebGL テクスチャにアップロードする。
video 要素は React ツリーに置かず、モジュールで保持する。

```ts
// src/source.ts(新規)
export const sourceState = {
  kind: null as 'image' | 'video' | null,
  video: null as HTMLVideoElement | null, // kind==='video' のとき有効
}

export async function loadVideoFile(file: File): Promise<HTMLVideoElement> {
  const video = document.createElement('video')
  video.muted = true
  video.loop = true
  video.playsInline = true
  video.src = URL.createObjectURL(file) // revoke しない(再生し続けるため)
  await new Promise<void>((res, rej) => {
    video.onloadeddata = () => res()
    video.onerror = () => rej(new Error('動画を読み込めませんでした'))
  })
  void video.play()
  return video
}
```

### renderer.ts への追加

```ts
// 既存の srcTex を使い回して動画の現在フレームを上書きする。
// サイズが変わった場合のみ再確保。HTMLVideoElement は UNPACK_FLIP_Y_WEBGL が効く。
uploadVideoFrame(video: HTMLVideoElement) {
  const w = video.videoWidth, h = video.videoHeight
  if (w === 0) return
  const gl = this.gl
  if (!this.srcTex || this.srcW !== w || this.srcH !== h) {
    this.setSource(video, w, h) // 既存メソッドで新規確保
    return
  }
  gl.bindTexture(gl.TEXTURE_2D, this.srcTex)
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video)
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
}
```

### 組み込み

- `App.tsx`: 「動画を開く」ボタン + file input(`accept="video/*"`)。ドロップも `video/*` を受ける。
  読み込み時に `sourceState.kind = 'video'`、store の `patch({ hasSource: true, sourceName: ... })`。
  画像を読み込んだら `sourceState.kind = 'image'` に戻し `sourceState.video?.pause()` して破棄。
- `store.ts`: `sourceKind: 'image' | 'video' | null` を追加(UI 表示用。真実は sourceState)。
- `PreviewCanvas.tsx` の rAF ループ先頭に追加:
  ```ts
  if (sourceState.kind === 'video' && sourceState.video && sourceState.video.readyState >= 2) {
    renderer.uploadVideoFrame(sourceState.video)
  }
  ```

### デモ動画(検証用・demo.ts に追加)

素材ファイルなしで検証できるよう、Canvas アニメーションを MediaRecorder で 4 秒録画して
webm Blob を作る `makeDemoVideo(): Promise<Blob>` を実装し、ヘッダーに「デモ動画」ボタンを追加する。

```ts
export async function makeDemoVideo(): Promise<Blob> {
  const c = document.createElement('canvas')
  c.width = 960; c.height = 600
  const g = c.getContext('2d')!
  const stream = c.captureStream(30)
  const rec = new MediaRecorder(stream, { mimeType: 'video/webm' })
  const chunks: Blob[] = []
  rec.ondataavailable = (e) => chunks.push(e.data)
  const done = new Promise<void>((res) => (rec.onstop = () => res()))
  rec.start()
  const t0 = performance.now()
  // 4秒間、動く円と流れるテキストを描く(内容は自由。輝度差があるものにする)
  await new Promise<void>((res) => {
    const draw = () => {
      const t = (performance.now() - t0) / 1000
      if (t > 4) return res()
      g.fillStyle = '#14121a'; g.fillRect(0, 0, 960, 600)
      for (let i = 0; i < 5; i++) {
        g.fillStyle = ['#e8b04b', '#e8743a', '#3a6ee8'][i % 3]
        g.beginPath()
        g.arc(480 + Math.sin(t * 1.3 + i * 2) * 320, 300 + Math.cos(t * 1.7 + i) * 180, 60, 0, 7)
        g.fill()
      }
      g.fillStyle = '#f2ead8'; g.font = '600 90px sans-serif'; g.textAlign = 'center'
      g.fillText('MOTION', 480, 320)
      requestAnimationFrame(draw)
    }
    draw()
  })
  rec.stop()
  await done
  return new Blob(chunks, { type: 'video/webm' })
}
```

「デモ動画」ボタンは `makeDemoVideo()` → `new File([blob], 'demo.webm')` → 通常の動画読み込みフローに流す。
デモビート(既存 `makeDemoAudio`)も同時に読み込んで再生開始する。

### M1 検証

1. `npx tsc --noEmit` が通る。
2. 「デモ動画」クリック → 動く映像にエフェクトがかかってプレビューされる。
3. エフェクトの追加/削除/並べ替えが動画でも効く。PNG 書き出しで現在フレームが保存できる。
4. コンソールエラーなし。

---

## M2: 前フレーム機構 + 新エフェクト4種

### 2-1. レンダラー変更: 最終パスの FBO 化と u_prev

フィードバック(残像)は「前フレームの最終出力」をシェーダーから読める必要がある。
現在 `renderToScreen` は最終パスを直接画面に描くため、最終出力をテクスチャとして
保持できない。次のように変更する:

1. **チェーンは常に全パスを FBO で実行**し、最終結果テクスチャを得る
   (`renderToPixels` の方式に統一)。
2. 最終結果を `prevFbo`(第3の FBO、`this.fbos` とは別のメンバ)に copy パスで転写する。
3. 画面表示は最終結果テクスチャを copy パスで default framebuffer に blit する。

```ts
// HEADER に1行追加:
// uniform sampler2D u_prev;
// runPass 内で texture unit 1 に prevFbo.tex をバインドし u_prev = 1 をセット
// (prevFbo が未作成またはサイズ違いなら、透明の1x1ダミーテクスチャをバインド)
```

注意点:

- `prevFbo` のサイズは出力サイズと同じ。**サイズが変わったら作り直し、黒でクリア**する
  (プレビューのウィンドウリサイズ、書き出し開始時に発生)。
- `renderToPixels` も同じ機構を通す(書き出しはフレーム順に呼ばれるので残像が正しく蓄積される)。
  書き出し開始時に prevFbo をクリアするための `resetFeedback()` メソッドを公開する。
- ピンポン FBO は2枚のままでよい(最終パスも i%2 で書く。読みと書きが同じ FBO に
  ならないことは交互構造で保証される)。

### 2-2. 新エフェクト定義

`src/effects/index.ts` に追加。`EffectDef` に `needsPrev?: boolean` を追加してよいが、
u_prev は全シェーダーで宣言されるため実際は登録作業のみ。EFFECT_ORDER の末尾に
`'vhs', 'displace', 'pixelsort', 'feedback'` を追加する。

**VHS(label: VHS)**

```glsl
uniform float u_scanline;  // 走査線 0..1 def 0.5
uniform float u_noise;     // ノイズ 0..1 def 0.3
uniform float u_bleed;     // 色滲み 0..1 def 0.4
uniform float u_jitter;    // 揺れ 0..1 def 0.3
float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
void main() {
  vec2 uv = v_uv;
  float t = floor(u_time * 15.0);
  // 行ジッター(3乗で「たまに大きくずれる」)
  float line = floor(uv.y * u_resolution.y / 3.0);
  float j = hash(vec2(line, t)) - 0.5;
  uv.x += j * j * j * u_jitter * 1.6;
  // 色滲み(R/B を横にずらす)
  float off = u_bleed * 0.004;
  vec3 c;
  c.r = texture(u_tex, clamp(uv + vec2(off, 0.0), 0.0, 1.0)).r;
  c.g = texture(u_tex, clamp(uv, 0.0, 1.0)).g;
  c.b = texture(u_tex, clamp(uv - vec2(off, 0.0), 0.0, 1.0)).b;
  // 走査線
  float sl = sin(uv.y * u_resolution.y * 3.14159) * 0.5 + 0.5;
  c *= 1.0 - u_scanline * 0.35 * sl;
  // 白ノイズ
  c += (hash(gl_FragCoord.xy + t) - 0.5) * u_noise * 0.25;
  outColor = vec4(c, 1.0);
}
```

**ディスプレイス(label: 波形ディスプレイス)**

```glsl
uniform float u_amount; // 振幅 0..1 def 0.2
uniform float u_freq;   // 周波数 1..50 def 12
uniform float u_speed;  // 速度 0..5 def 1
void main() {
  vec2 uv = v_uv;
  uv.x += sin(uv.y * u_freq + u_time * u_speed) * u_amount * 0.05;
  uv.y += cos(uv.x * u_freq * 0.7 + u_time * u_speed * 1.3) * u_amount * 0.03;
  outColor = texture(u_tex, clamp(uv, 0.0, 1.0));
}
```

**ピクセルソート(label: ピクセルソート)** — 本物のソートは1パスでは不可能なので、
「閾値より明るいピクセルを方向に沿って引き伸ばす」近似(最大値スメア)で実装する。

```glsl
uniform float u_threshold; // 閾値 0..1 def 0.55
uniform float u_length;    // 長さ 0..1 def 0.3
uniform float u_angle;     // 角度 0..360 def 90 (step 1)
void main() {
  vec4 c = texture(u_tex, v_uv);
  float a = radians(u_angle);
  // 32サンプルで u_length×画面高さ ぶんを走査
  vec2 stepv = vec2(cos(a), sin(a)) * (u_length * u_resolution.y / 32.0) / u_resolution;
  vec3 best = c.rgb;
  float bestLum = dot(best, vec3(0.299, 0.587, 0.114));
  for (int i = 1; i <= 32; i++) {
    vec3 s = texture(u_tex, clamp(v_uv - stepv * float(i), 0.0, 1.0)).rgb;
    float sl = dot(s, vec3(0.299, 0.587, 0.114));
    if (sl > bestLum && sl > u_threshold) { best = s; bestLum = sl; }
  }
  outColor = vec4(mix(c.rgb, best, 0.85), c.a);
}
```

**フィードバック(label: フィードバック)** — u_prev(前フレーム最終出力)を使う。

```glsl
uniform float u_amount; // 残像 0..0.95 def 0.6
uniform float u_zoom;   // ズーム -0.1..0.1 def 0.02
void main() {
  vec4 cur = texture(u_tex, v_uv);
  vec2 puv = (v_uv - 0.5) * (1.0 - u_zoom) + 0.5;
  vec4 prev = texture(u_prev, clamp(puv, 0.0, 1.0));
  outColor = mix(cur, prev, u_amount);
}
```

### M2 検証

1. `npx tsc --noEmit`。
2. デモ素材(画像)で4種を1つずつ追加し、それぞれ見た目が変わることをスクリーンショットで確認。
3. フィードバック: ズーム 0.05・残像 0.8 で、動画+ディスプレイスの上に重ねると
   尾を引く残像が出る(静止画像+動きのないスタックでは変化が見えないので注意)。
4. ウィンドウをリサイズしてもクラッシュ・描画乱れがない。コンソールエラーなし。

---

## M3: オフライン信号解析

書き出しはリアルタイム再生しないため AnalyserNode が使えない。AudioBuffer から
全フレーム分のシグナルを**事前計算**する。プレビューとの見た目一致のため、
AnalyserNode の挙動(dB スケール)を近似する。

### 共有定数の切り出し(audio/engine.ts)

```ts
export const BANDS = { low: [20, 250], mid: [250, 2000], high: [2000, 12000] } as const
export const BAND_GAINS = { low: 1.2, mid: 1.6, high: 2.2 } as const
export const LEVEL_GAIN = 2.2
export const ATTACK = 0.55
export const RELEASE = 0.12
```

engine.ts の `update()` 内のマジックナンバーをこれらの参照に置き換える。

### src/audio/offline.ts(新規)

```ts
import type { SignalKey } from './engine'
export type FrameSignals = Record<SignalKey, number>

// fps間隔でシグナル列を返す。frames[i] は時刻 start + i/fps のシグナル。
export function computeOfflineSignals(
  buffer: AudioBuffer, fps: number, start: number, end: number,
): FrameSignals[]
```

実装手順:

1. モノラルにミックスダウン(全チャンネル平均)した Float32Array を作る。
2. 各フレーム時刻 `t = start + i / fps` について、中心サンプル `Math.round(t * sampleRate)` の
   周りに **2048 サンプルの窓**を取り(範囲外は 0 詰め)、Hann 窓を掛けて **radix-2 FFT**。
   FFT は自前実装する(約40行。複素数を re/im の2配列で持つ反復版ビットリバース+バタフライ。
   ライブラリ追加はしない)。
3. ビン k の振幅 `mag = sqrt(re²+im²)` を dB に変換して AnalyserNode の byte 値相当へ:
   ```ts
   const db = 20 * Math.log10((2 * mag) / (N * 0.5) + 1e-12) // 0.5 = Hann窓の平均ゲイン
   const v = Math.min(Math.max((db - (-100)) / (-30 - (-100)), 0), 1) // AnalyserのdBレンジ
   ```
4. 帯域ごとに BANDS のビン範囲(`k = freq / sampleRate * N`)で v を平均し、BAND_GAINS を
   掛けて 0..1 にクランプ。level は窓の RMS × LEVEL_GAIN(FFT不要、時間領域で計算)。
5. フレーム列に対して engine.ts と同じ ATTACK/RELEASE スムージングを順に適用
   (初期値 0。 `s += (v - s) * (v > s ? ATTACK : RELEASE)`)。

### M3 検証

tsc に加えて、簡易一致テストをブラウザコンソールで行う:
`computeOfflineSignals` をデモビートで実行し、low の系列がビート周期(112BPM ≒ 0.536秒
間隔)で山を打つこと、値域が 0..1 に収まることを `console.log` で目視確認する
(App.tsx に一時的なデバッグ呼び出しを入れてよいが、確認後必ず削除する)。

---

## M4: MP4 書き出し

### 依存追加

```bash
export PATH="$HOME/.local/node/bin:$PATH"
npm install mp4-muxer
```

(`mp4-muxer` は Vanilagy 製の軽量 muxer。WebCodecs の EncodedChunk をそのまま受け取れる。)

### src/export/video.ts(新規)

```ts
import { Muxer, ArrayBufferTarget } from 'mp4-muxer'

export interface VideoExportOptions {
  height: number   // 0 = ソースの高さ
  fps: number      // 30 固定でよい
  start: number    // 秒(M6まで 0 固定)
  end: number      // 秒(M6まで audio.duration 固定)
}
export interface CancelToken { cancelled: boolean }

export async function exportMP4(
  opts: VideoExportOptions,
  onProgress: (frame: number, total: number) => void,
  cancel: CancelToken,
): Promise<Blob>
```

処理フロー(この順で実装する):

1. **前提チェック:** renderer にソースあり、audioEngine にバッファあり。
   `typeof VideoEncoder === 'undefined'` なら「このブラウザは MP4 書き出しに未対応です
   (Chrome/Edge を使ってください)」を throw。
2. **サイズ決定:** `h = opts.height || renderer.srcH`、`w = round(h * srcW / srcH)`。
   **H.264 の制約で w, h とも偶数に丸める**こと。
3. **シグナル事前計算:** `computeOfflineSignals(buffer, fps, start, end)`(M3)。
4. **muxer / encoder 構成:**
   ```ts
   const muxer = new Muxer({
     target: new ArrayBufferTarget(),
     video: { codec: 'avc', width: w, height: h },
     audio: { codec: 'aac', sampleRate: buffer.sampleRate, numberOfChannels: buffer.numberOfChannels },
     fastStart: 'in-memory',
   })
   const videoEncoder = new VideoEncoder({
     output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
     error: (e) => { throw e },
   })
   videoEncoder.configure({ codec: avcCodec(h), width: w, height: h, bitrate: 10_000_000 })
   // avcCodec: h<=720 → 'avc1.64001f', h<=1080 → 'avc1.640028', それ以上 → 'avc1.640033'
   const audioEncoder = new AudioEncoder({
     output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
     error: (e) => { throw e },
   })
   audioEncoder.configure({ codec: 'mp4a.40.2', sampleRate: buffer.sampleRate,
     numberOfChannels: buffer.numberOfChannels, bitrate: 192_000 })
   ```
5. **音声エンコード:** AudioBuffer の [start, end) 区間を 4096 フレームずつ
   `AudioData`(format `'f32-planar'`、data はチャンネル順に連結した Float32Array、
   timestamp はマイクロ秒 `Math.round(offsetFrames / sampleRate * 1e6)`)にして
   `audioEncoder.encode()`。全部先に流してよい。
6. **映像フレームループ:** `total = ceil((end - start) * fps)`。
   `renderer.resetFeedback()` してから各フレーム i について:
   - `t = start + i / fps`
   - 動画ソースなら `await seekVideo(video, t % video.duration)` してから
     `renderer.uploadVideoFrame(video)`。seekVideo は `seeked` イベントを await する:
     ```ts
     function seekVideo(video: HTMLVideoElement, t: number) {
       return new Promise<void>((res) => {
         if (Math.abs(video.currentTime - t) < 1 / 120) return res()
         const on = () => { video.removeEventListener('seeked', on); res() }
         video.addEventListener('seeked', on)
         video.currentTime = t
       })
     }
     ```
     書き出し開始時に `video.pause()`、終了後に再生再開する。
   - `resolved = resolveEffects(useApp.getState().effects, signals[i])`
   - `px = renderer.renderToPixels(resolved, t, w, h)`(u_time には**書き出し時刻 t** を渡す。
     performance.now ではない。グレイン等の時間アニメーションが再現可能になる)
   - ```ts
     const frame = new VideoFrame(px, {
       format: 'RGBA', codedWidth: w, codedHeight: h,
       timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps),
     })
     videoEncoder.encode(frame, { keyFrame: i % 60 === 0 })
     frame.close()
     ```
   - `onProgress(i + 1, total)`。**エンコードキューの詰まり防止:**
     `if (videoEncoder.encodeQueueSize > 4) await new Promise(r => setTimeout(r))` を挟む。
   - `if (cancel.cancelled)` なら encoder を `close()` して throw(呼び出し側で握りつぶす)。
7. **終了処理:** `await videoEncoder.flush(); await audioEncoder.flush(); muxer.finalize()`
   → `new Blob([muxer.target.buffer], { type: 'video/mp4' })` を返す。

### レンダラー側の注意

- `renderToPixels` を毎フレーム呼ぶと FBO サイズがプレビューと書き出しで交互に変わり
  作り直しが多発する。**書き出し中はプレビューの描画を止める**:
  store に `exporting: boolean` を追加し、PreviewCanvas の rAF ループは
  `exporting === true` の間 render をスキップする(ループ自体は回してよい)。
- `renderer.resetFeedback()`(M2 で追加)を書き出し開始時に呼ぶ。

### UI(App.tsx)

- ヘッダーの書き出しを「PNG」「MP4」2ボタンに。MP4 は `hasSource && hasAudio` のとき有効。
- 書き出し中はヘッダー直下に進捗バー(`exportProgress: {frame, total}` を store 経由で表示、
  更新は 10 フレームに1回程度に間引く)と「キャンセル」ボタンを表示。
- 完了したら `designvisual-<timestamp>.mp4` としてダウンロード(PNG と同じ a.click() 方式)。

### M4 検証

1. `npx tsc --noEmit`。
2. デモ動画+デモビートを読み込み、エフェクトを2〜3個(うち1つは♪マッピング付き)重ねて
   MP4 書き出し。進捗バーが進み、8秒・音声付きの mp4 がダウンロードされる。
3. キャンセルボタンで中断でき、その後プレビューが正常に再開する。
4. 静止画+デモビートでも書き出せる(画像ソースの場合 seek は不要で毎フレーム同じ絵+
   エフェクトの時間変化のみ)。
5. コンソールエラーなし(WebCodecs のエラーは error コールバック経由で出るので注意)。

---

## M5: プリセット保存 / 読み込み

### src/presets.ts(新規)

```ts
export interface Preset { name: string; effects: PresetEffect[] }
// EffectInstance から id を除いたもの(type/enabled/params/mappings)
const KEY = 'designvisual.presets'
export function listPresets(): Preset[]           // localStorage から読む(壊れたJSONは空扱い)
export function savePreset(name: string, effects: EffectInstance[]): void  // 同名は上書き
export function deletePreset(name: string): void
export function applyPreset(p: Preset): EffectInstance[]  // createEffect で id を再割当してから
                                                          // params/mappings を上書き
```

`applyPreset` では **EFFECTS に存在しない type と、パラメータ定義にない key を無視**する
(将来エフェクト名が変わっても壊れないように)。

### UI(EffectStackPanel.tsx の panel-head に追加)

- プリセット select(先頭は「プリセット…」のプレースホルダー)+「保存」ボタン。
- 保存は `window.prompt('プリセット名')` でよい。選択したら即適用(`setEffects`)。
- 削除は select の横に「×」(選択中のみ有効)。

### M5 検証

スタックを組んで保存 → リロード → プリセット選択で復元される(マッピング含む)。

---

## M6(任意): 書き出し範囲指定

- Transport に「範囲: [start] 〜 [end] 秒」の number input を2つ追加(デフォルト 0〜duration)。
- store に `exportRange: { start: number; end: number } | null`。
- exportMP4 の opts に渡すだけ。バリデーション: `0 <= start < end <= duration`。

---

## Phase 2 完了条件(受け入れチェックリスト)

- [x] 動画(mp4/webm)をドロップするとループ再生され、全エフェクトが適用される
- [x] VHS / ディスプレイス / ピクセルソート / フィードバックが追加され、それぞれ効果が見える
- [x] 音声付き MP4 が書き出せる(動画ソース・画像ソース両方)。再生してエフェクトの
      音反応が焼き込まれている(直接呼び出しでヘッダー `ftyp isom` を確認、
      画像ソース10.4MB/240フレーム、動画ソース10.4MB/240フレーム・約13.4秒)
- [x] 書き出しは進捗表示され、キャンセルできる。書き出し後プレビューが正常に戻る
- [x] プリセットの保存・復元・削除ができ、リロード後も残る(localStorage)
- [x] `npx tsc --noEmit` が通り、コンソールエラーがゼロ
- [x] REQUIREMENTS.md の Phase 2 項目にチェックを付けて更新する

## 既知の制約(実装しないが把握しておく)

- 動画の seek ベース抽出は遅い(1080p で実時間の 2〜5 倍程度)。高速化(WebCodecs
  VideoDecoder でのフレーム精度デコード)は Phase 3 以降の課題。
- MP4 書き出しは Chrome/Edge のみ。未対応ブラウザではボタン押下時にエラーメッセージを出す。
- プレビューの AnalyserNode とオフライン FFT は完全一致しない(近似)。ビートの山が
  合っていれば良しとする。
