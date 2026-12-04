/**
 * 落款：只剩落款线（rule）。
 *
 * 线条猫已被活猫取代（components/ink-cat/：落款时入场、影片结束后自由活动），
 * 这里保留它原本一起画的落款线 —— 墨线随落墨洇开画出，侧光扫过时被同一道光点亮（rule-lit）。
 * 落款线用 SVG 渐变描边（stroke="url(#ic-cat-tone)"），是首访冷启动洇开窗口那处卡顿的来源，
 * InkCover 的 preroll 会把它推到开钟之前。
 */

export default function InkCat() {
  return (
    <svg className="ic-cat" viewBox="-64 -24 104 141" role="presentation" focusable="false" aria-hidden="true">
      <defs>
        {/* 墨分五色：焦 → 浓 → 重 → 淡 → 清（由 --ink-paper / --ink-gold / --ink-jade 推出） */}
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
    </svg>
  );
}