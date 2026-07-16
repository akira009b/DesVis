// エフェクト定義: フラグメントシェーダー本体 + パラメータ仕様。
// サイズ系パラメータは出力解像度に依存しないよう、高さ基準(1080換算 or セル数)で扱う。

export interface ParamDef {
  key: string
  label: string
  min: number
  max: number
  def: number
  step?: number
}

export interface EffectDef {
  type: string
  label: string
  frag: string
  params: ParamDef[]
}

const grain: EffectDef = {
  type: 'grain',
  label: 'フィルムグレイン',
  params: [
    { key: 'amount', label: '量', min: 0, max: 1, def: 0.25 },
    { key: 'size', label: '粒サイズ', min: 1, max: 8, def: 2 },
  ],
  frag: `
uniform float u_amount;
uniform float u_size;
float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
void main() {
  vec4 c = texture(u_tex, v_uv);
  float px = max(u_size * u_resolution.y / 1080.0, 1.0);
  vec2 g = floor(gl_FragCoord.xy / px);
  float t = floor(u_time * 24.0);
  float n = hash(g + vec2(t * 7.13, t * 3.77));
  c.rgb += (n - 0.5) * u_amount;
  outColor = c;
}`,
}

const halftone: EffectDef = {
  type: 'halftone',
  label: 'ハーフトーン',
  params: [
    { key: 'cells', label: '網点数', min: 20, max: 300, def: 90 },
    { key: 'angle', label: '角度', min: 0, max: 180, def: 25 },
    { key: 'mix', label: 'ミックス', min: 0, max: 1, def: 1 },
  ],
  frag: `
uniform float u_cells;
uniform float u_angle;
uniform float u_mix;
void main() {
  vec4 orig = texture(u_tex, v_uv);
  float cell = max(u_resolution.y / u_cells, 2.0);
  float a = radians(u_angle);
  mat2 R = mat2(cos(a), -sin(a), sin(a), cos(a));
  vec2 p = R * gl_FragCoord.xy;
  vec2 center = (floor(p / cell) + 0.5) * cell;
  vec2 suv = (transpose(R) * center) / u_resolution;
  vec3 src = texture(u_tex, clamp(suv, 0.0, 1.0)).rgb;
  float lum = dot(src, vec3(0.299, 0.587, 0.114));
  float cov = 1.0 - lum;
  float r = cell * 0.62 * sqrt(cov);
  float d = length(p - center);
  float ink = 1.0 - smoothstep(r - 0.8, r + 0.8, d);
  vec3 ht = mix(vec3(0.96, 0.95, 0.92), vec3(0.07, 0.07, 0.08), ink);
  outColor = vec4(mix(orig.rgb, ht, u_mix), orig.a);
}`,
}

const chroma: EffectDef = {
  type: 'chroma',
  label: '色収差',
  params: [{ key: 'amount', label: '量', min: 0, max: 1, def: 0.3 }],
  frag: `
uniform float u_amount;
void main() {
  vec2 dir = v_uv - 0.5;
  vec2 off = dir * u_amount * 0.06;
  float r = texture(u_tex, v_uv + off).r;
  float g = texture(u_tex, v_uv).g;
  float b = texture(u_tex, v_uv - off).b;
  float a = texture(u_tex, v_uv).a;
  outColor = vec4(r, g, b, a);
}`,
}

const adjust: EffectDef = {
  type: 'adjust',
  label: '色調補正',
  params: [
    { key: 'brightness', label: '明るさ', min: -0.5, max: 0.5, def: 0 },
    { key: 'contrast', label: 'コントラスト', min: -1, max: 1, def: 0 },
    { key: 'saturation', label: '彩度', min: 0, max: 2, def: 1 },
    { key: 'hue', label: '色相', min: 0, max: 360, def: 0, step: 1 },
  ],
  frag: `
uniform float u_brightness;
uniform float u_contrast;
uniform float u_saturation;
uniform float u_hue;
vec3 hueRotate(vec3 color, float angle) {
  float c = cos(angle), s = sin(angle);
  mat3 m = mat3(
    0.299 + 0.701 * c + 0.168 * s, 0.587 - 0.587 * c + 0.330 * s, 0.114 - 0.114 * c - 0.497 * s,
    0.299 - 0.299 * c - 0.328 * s, 0.587 + 0.413 * c + 0.035 * s, 0.114 - 0.114 * c + 0.292 * s,
    0.299 - 0.300 * c + 1.250 * s, 0.587 - 0.588 * c - 1.050 * s, 0.114 + 0.886 * c - 0.203 * s
  );
  return color * m;
}
void main() {
  vec4 t = texture(u_tex, v_uv);
  vec3 c = t.rgb;
  c += u_brightness;
  c = (c - 0.5) * (1.0 + u_contrast) + 0.5;
  float l = dot(clamp(c, 0.0, 1.0), vec3(0.299, 0.587, 0.114));
  c = mix(vec3(l), c, u_saturation);
  c = hueRotate(c, radians(u_hue));
  outColor = vec4(clamp(c, 0.0, 1.0), t.a);
}`,
}

const vignette: EffectDef = {
  type: 'vignette',
  label: 'ビネット',
  params: [
    { key: 'amount', label: '量', min: 0, max: 1, def: 0.5 },
    { key: 'radius', label: '半径', min: 0.3, max: 1.4, def: 0.9 },
    { key: 'softness', label: 'ぼかし', min: 0.05, max: 1, def: 0.5 },
  ],
  frag: `
uniform float u_amount;
uniform float u_radius;
uniform float u_softness;
void main() {
  vec4 c = texture(u_tex, v_uv);
  vec2 p = (v_uv - 0.5) * vec2(u_resolution.x / u_resolution.y, 1.0);
  float d = length(p);
  float vig = smoothstep(u_radius, u_radius - max(u_softness, 0.01), d);
  c.rgb *= mix(1.0, vig, u_amount);
  outColor = c;
}`,
}

const vhs: EffectDef = {
  type: 'vhs',
  label: 'VHS',
  params: [
    { key: 'scanline', label: '走査線', min: 0, max: 1, def: 0.5 },
    { key: 'noise', label: 'ノイズ', min: 0, max: 1, def: 0.3 },
    { key: 'bleed', label: '色滲み', min: 0, max: 1, def: 0.4 },
    { key: 'jitter', label: '揺れ', min: 0, max: 1, def: 0.3 },
  ],
  frag: `
uniform float u_scanline;
uniform float u_noise;
uniform float u_bleed;
uniform float u_jitter;
float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
void main() {
  vec2 uv = v_uv;
  float t = floor(u_time * 15.0);
  float line = floor(uv.y * u_resolution.y / 3.0);
  float j = hash(vec2(line, t)) - 0.5;
  uv.x += j * j * j * u_jitter * 1.6;
  float off = u_bleed * 0.004;
  vec3 c;
  c.r = texture(u_tex, clamp(uv + vec2(off, 0.0), 0.0, 1.0)).r;
  c.g = texture(u_tex, clamp(uv, 0.0, 1.0)).g;
  c.b = texture(u_tex, clamp(uv - vec2(off, 0.0), 0.0, 1.0)).b;
  float sl = sin(uv.y * u_resolution.y * 3.14159) * 0.5 + 0.5;
  c *= 1.0 - u_scanline * 0.35 * sl;
  c += (hash(gl_FragCoord.xy + t) - 0.5) * u_noise * 0.25;
  outColor = vec4(c, 1.0);
}`,
}

const displace: EffectDef = {
  type: 'displace',
  label: '波形ディスプレイス',
  params: [
    { key: 'amount', label: '振幅', min: 0, max: 1, def: 0.2 },
    { key: 'freq', label: '周波数', min: 1, max: 50, def: 12 },
    { key: 'speed', label: '速度', min: 0, max: 5, def: 1 },
  ],
  frag: `
uniform float u_amount;
uniform float u_freq;
uniform float u_speed;
void main() {
  vec2 uv = v_uv;
  uv.x += sin(uv.y * u_freq + u_time * u_speed) * u_amount * 0.05;
  uv.y += cos(uv.x * u_freq * 0.7 + u_time * u_speed * 1.3) * u_amount * 0.03;
  outColor = texture(u_tex, clamp(uv, 0.0, 1.0));
}`,
}

const pixelsort: EffectDef = {
  type: 'pixelsort',
  label: 'ピクセルソート',
  params: [
    { key: 'threshold', label: '閾値', min: 0, max: 1, def: 0.55 },
    { key: 'length', label: '長さ', min: 0, max: 1, def: 0.3 },
    { key: 'angle', label: '角度', min: 0, max: 360, def: 90, step: 1 },
  ],
  frag: `
uniform float u_threshold;
uniform float u_length;
uniform float u_angle;
void main() {
  vec4 c = texture(u_tex, v_uv);
  float a = radians(u_angle);
  vec2 stepv = vec2(cos(a), sin(a)) * (u_length * u_resolution.y / 32.0) / u_resolution;
  vec3 best = c.rgb;
  float bestLum = dot(best, vec3(0.299, 0.587, 0.114));
  for (int i = 1; i <= 32; i++) {
    vec3 s = texture(u_tex, clamp(v_uv - stepv * float(i), 0.0, 1.0)).rgb;
    float sl = dot(s, vec3(0.299, 0.587, 0.114));
    if (sl > bestLum && sl > u_threshold) { best = s; bestLum = sl; }
  }
  outColor = vec4(mix(c.rgb, best, 0.85), c.a);
}`,
}

const feedback: EffectDef = {
  type: 'feedback',
  label: 'フィードバック',
  params: [
    { key: 'amount', label: '残像', min: 0, max: 0.95, def: 0.6 },
    { key: 'zoom', label: 'ズーム', min: -0.1, max: 0.1, def: 0.02 },
  ],
  frag: `
uniform float u_amount;
uniform float u_zoom;
void main() {
  vec4 cur = texture(u_tex, v_uv);
  vec2 puv = (v_uv - 0.5) * (1.0 - u_zoom) + 0.5;
  vec4 prev = texture(u_prev, clamp(puv, 0.0, 1.0));
  outColor = mix(cur, prev, u_amount);
}`,
}

const posterize: EffectDef = {
  type: 'posterize',
  label: 'ポスタライズ',
  params: [
    { key: 'levels', label: '色数', min: 2, max: 16, def: 4, step: 1 },
    { key: 'mix', label: 'ミックス', min: 0, max: 1, def: 1 },
  ],
  frag: `
uniform float u_levels;
uniform float u_mix;
void main() {
  vec4 c = texture(u_tex, v_uv);
  float n = max(u_levels - 1.0, 1.0);
  vec3 p = floor(c.rgb * n + 0.5) / n;
  outColor = vec4(mix(c.rgb, p, u_mix), c.a);
}`,
}

const pixelate: EffectDef = {
  type: 'pixelate',
  label: 'ピクセレート',
  params: [{ key: 'cells', label: 'セル数', min: 8, max: 300, def: 60 }],
  frag: `
uniform float u_cells;
void main() {
  float cell = max(u_resolution.y / u_cells, 1.0);
  vec2 p = (floor(gl_FragCoord.xy / cell) + 0.5) * cell;
  outColor = texture(u_tex, clamp(p / u_resolution, 0.0, 1.0));
}`,
}

const blocknoise: EffectDef = {
  type: 'blocknoise',
  label: 'ブロックノイズ',
  params: [
    { key: 'amount', label: '発生率', min: 0, max: 1, def: 0.3 },
    { key: 'blocks', label: 'ブロック数', min: 4, max: 80, def: 24 },
    { key: 'shift', label: 'ずらし量', min: 0, max: 1, def: 0.5 },
  ],
  frag: `
uniform float u_amount;
uniform float u_blocks;
uniform float u_shift;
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
    float co = off * 0.3;
    outColor = vec4(
      texture(u_tex, clamp(uv + vec2(co, 0.0), 0.0, 1.0)).r,
      texture(u_tex, uv).g,
      texture(u_tex, clamp(uv - vec2(co, 0.0), 0.0, 1.0)).b,
      1.0);
    return;
  }
  outColor = texture(u_tex, uv);
}`,
}

const slitscan: EffectDef = {
  type: 'slitscan',
  label: 'スリットスキャン',
  params: [
    { key: 'speed', label: '速度', min: 0.05, max: 2, def: 0.3 },
    { key: 'width', label: '帯の幅', min: 0.01, max: 0.5, def: 0.06 },
    { key: 'mix', label: 'ミックス', min: 0, max: 1, def: 1 },
  ],
  frag: `
uniform float u_speed;
uniform float u_width;
uniform float u_mix;
void main() {
  vec4 cur = texture(u_tex, v_uv);
  vec4 prev = texture(u_prev, v_uv);
  float slit = fract(u_time * u_speed);
  float d = abs(v_uv.y - slit);
  d = min(d, 1.0 - d);
  float fresh = 1.0 - smoothstep(u_width * 0.5, u_width, d);
  vec4 frozen = mix(prev, cur, fresh);
  outColor = mix(cur, frozen, u_mix);
}`,
}

const HSV2RGB = `
vec3 hsv2rgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}
`

const spectrum: EffectDef = {
  type: 'spectrum',
  label: 'スペクトラム',
  params: [
    { key: 'bars', label: 'バー本数', min: 8, max: 128, def: 48, step: 1 },
    { key: 'height', label: '高さ', min: 0, max: 1, def: 0.4 },
    { key: 'opacity', label: '不透明度', min: 0, max: 1, def: 0.9 },
    { key: 'hue', label: '色相', min: 0, max: 360, def: 40, step: 1 },
  ],
  frag:
    HSV2RGB +
    `
uniform float u_bars;
uniform float u_height;
uniform float u_opacity;
uniform float u_hue;
void main() {
  vec4 c = texture(u_tex, v_uv);
  float bar = (floor(v_uv.x * u_bars) + 0.5) / u_bars;
  float v = texture(u_fft, vec2(bar, 0.25)).r;
  float h = v * u_height;
  float gap = step(0.08, fract(v_uv.x * u_bars)) * step(fract(v_uv.x * u_bars), 0.92);
  float on = step(v_uv.y, h) * gap;
  vec3 col = hsv2rgb(vec3(u_hue / 360.0, 0.75, 1.0));
  outColor = vec4(mix(c.rgb, col, on * u_opacity), c.a);
}`,
}

const waveform: EffectDef = {
  type: 'waveform',
  label: '波形',
  params: [
    { key: 'pos', label: '縦位置', min: 0, max: 1, def: 0.5 },
    { key: 'height', label: '振幅', min: 0, max: 1, def: 0.25 },
    { key: 'thick', label: '太さ', min: 0.002, max: 0.05, def: 0.01 },
    { key: 'opacity', label: '不透明度', min: 0, max: 1, def: 0.9 },
    { key: 'hue', label: '色相', min: 0, max: 360, def: 40, step: 1 },
  ],
  frag:
    HSV2RGB +
    `
uniform float u_pos;
uniform float u_height;
uniform float u_thick;
uniform float u_opacity;
uniform float u_hue;
void main() {
  vec4 c = texture(u_tex, v_uv);
  float w = texture(u_fft, vec2(v_uv.x, 0.75)).r;
  float y = u_pos + (w - 0.5) * u_height * 2.0;
  float line = 1.0 - smoothstep(u_thick * 0.5, u_thick, abs(v_uv.y - y));
  vec3 col = hsv2rgb(vec3(u_hue / 360.0, 0.75, 1.0));
  outColor = vec4(mix(c.rgb, col, line * u_opacity), c.a);
}`,
}

export const EFFECTS: Record<string, EffectDef> = {
  grain,
  halftone,
  chroma,
  adjust,
  vignette,
  vhs,
  displace,
  pixelsort,
  feedback,
  posterize,
  pixelate,
  blocknoise,
  slitscan,
  spectrum,
  waveform,
}
export const EFFECT_ORDER = [
  'grain',
  'halftone',
  'chroma',
  'adjust',
  'vignette',
  'vhs',
  'displace',
  'pixelsort',
  'feedback',
  'posterize',
  'pixelate',
  'blocknoise',
  'slitscan',
  'spectrum',
  'waveform',
]
