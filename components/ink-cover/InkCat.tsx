/**
 * 落款猫：逐笔移植自现有封面组件（components/LaserCarvingCover.tsx）的悬挂造型，
 * 只作为落款出现一次，之后完全不动。
 *
 * 与画面同一套光与墨：
 * - 线条走墨分五色（挂点最浓 → 尾最淡，焦/浓/重/淡/清），异瞳沿用青玉与金的冷暖对；
 * - 落款线（rule）是墨线，随落墨洇开画出，侧光扫过时被同一道光点亮（rule-lit）；
 * - 笔画推进时头部带一段湿锋高光（.front，运行时克隆），签完即退。
 */

const STROKES: { i: number; d: string; soft: number; thin: number }[] = [
  { i: 0, d: "M-21 0Q-27 -8 -30 -17Q-23.5 -13 -19.5 -6", soft: 5.6, thin: 2.0 },
  { i: 1, d: "M-9 -2Q-11 -12 -16 -22Q-16 -13 -12.5 -5", soft: 5.6, thin: 2.0 },
  { i: 2, d: "M-7 3Q-20 -3 -25 8Q-29 19 -21 27Q-12 33 -1 30Q10 25 11 12Q9 4 -7 3", soft: 5.6, thin: 2.0 },
  { i: 3, d: "M-16 29Q-23 42 -22 56Q-21 72 -14 84Q-8 93 1 93Q10 90 12 78Q16 58 13 42Q11 31 2 29", soft: 5.6, thin: 2.0 },
  { i: 4, d: "M-13 38Q-17 50 -15 60", soft: 5.6, thin: 2.0 },
  { i: 5, d: "M-19.5 63a5 4 0 1 0 10 0a5 4 0 1 0 -10 0", soft: 4.48, thin: 1.6 },
  { i: 6, d: "M8 34Q15 22 17 10", soft: 4.48, thin: 1.6 },
  { i: 7, d: "M13 7a4.5 3.5 0 1 0 9 0a4.5 3.5 0 1 0 -9 0", soft: 3.92, thin: 1.4 },
  { i: 8, d: "M9 88Q7 100 2 109", soft: 4.48, thin: 1.6 },
  { i: 9, d: "M-3.5 111a5 4 0 1 0 10 0a5 4 0 1 0 -10 0", soft: 3.92, thin: 1.4 },
  { i: 10, d: "M-6 90Q-8 97 -5 103", soft: 3.92, thin: 1.4 },
  { i: 11, d: "M-9 105a4.5 3.5 0 1 0 9 0a4.5 3.5 0 1 0 -9 0", soft: 3.36, thin: 1.2 },
  { i: 12, d: "M11 82L14.365 69.443", soft: 5.6, thin: 2.0 },
  { i: 13, d: "M14.365 69.443L25.623 62.943", soft: 4.59, thin: 1.64 },
  { i: 14, d: "M25.623 62.943L38.18 66.308", soft: 3.7, thin: 1.32 },
  { i: 15, d: "M-18 12Q-14 9 -10 12Q-14 14.7 -18 12", soft: 3.08, thin: 1.1 },
  { i: 16, d: "M-1.6 10Q1 7.9 3.6 10Q1 11.89 -1.6 10", soft: 3.08, thin: 1.1 },
  { i: 17, d: "M-6 17L-2.6 17L-4.3 19.2Z", soft: 3.08, thin: 1.1 },
  { i: 18, d: "M-27 15Q-31 15.8 -33 17.4", soft: 2.52, thin: 0.9 },
  { i: 19, d: "M-26 19Q-29.6 20.8 -31 22.8", soft: 2.52, thin: 0.9 },
  { i: 20, d: "M9 17Q12.6 18.2 14.4 20", soft: 2.52, thin: 0.9 }
];

const VOLUMES = [
  "M-7 3Q-20 -3 -25 8Q-29 19 -21 27Q-12 33 -1 30Q10 25 11 12Q9 4 -7 3Z",
  "M-16 29Q-23 42 -22 56Q-21 72 -14 84Q-8 93 1 93Q10 90 12 78Q16 58 13 42Q11 31 2 29Z"
];

export default function InkCat() {
  return (
    <svg className="ic-cat" viewBox="-64 -24 104 141" role="presentation" focusable="false" aria-hidden="true">
      <defs>
        {/* 墨分五色：挂点焦 → 浓 → 重 → 淡 → 尾清（由 --ink-paper / --ink-gold / --ink-jade 推出） */}
        <linearGradient id="ic-cat-tone" gradientUnits="userSpaceOnUse" x1="0" y1="-24" x2="0" y2="117">
          <stop offset="0" stopColor="#dcceb1" />
          <stop offset="0.34" stopColor="#e5ddca" />
          <stop offset="0.6" stopColor="#c8c1ae" />
          <stop offset="0.82" stopColor="#b0aaa3" />
          <stop offset="1" stopColor="#8ea295" />
        </linearGradient>
        {/* 侧光扫过落款线时的同一道光（x1/x2 由时间轴按光带位置写入） */}
        <linearGradient id="ic-rule-lit" gradientUnits="userSpaceOnUse" x1="-400" y1="0" x2="-340" y2="0">
          <stop offset="0" stopColor="#fff8ea" stopOpacity="0" />
          <stop offset="0.5" stopColor="#fff8ea" stopOpacity="0.95" />
          <stop offset="1" stopColor="#fff8ea" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path className="rule d" data-i="-2" pathLength={1} stroke="url(#ic-cat-tone)" d="M-64 0L0 0" />
      <path className="rule-lit" stroke="url(#ic-rule-lit)" d="M-64 0L0 0" />
      {STROKES.map((s) => (
        <path key={"s" + s.i} className="soft d" data-i={s.i} pathLength={1} stroke="url(#ic-cat-tone)" strokeWidth={s.soft} d={s.d} />
      ))}
      {STROKES.map((s) => (
        <path key={"t" + s.i} className="thin d" data-i={s.i} pathLength={1} stroke="url(#ic-cat-tone)" strokeWidth={s.thin} d={s.d} />
      ))}
      {VOLUMES.map((d, k) => (
        <path key={"v" + k} className="vol f" d={d} />
      ))}
      <g className="eyes f">
        <circle className="iris-n" cx="-14" cy="12" r="2.8" />
        <ellipse className="pupil" cx="-14" cy="12" rx="0.95" ry="1.9" />
        <circle className="glint" cx="-14.78" cy="11.1" r="0.62" />
        <circle className="iris-f" cx="1" cy="10" r="1.9" />
        <ellipse className="pupil" cx="1" cy="10" rx="0.62" ry="1.35" />
        <circle className="glint" cx="0.47" cy="9.39" r="0.46" />
      </g>
    </svg>
  );
}
