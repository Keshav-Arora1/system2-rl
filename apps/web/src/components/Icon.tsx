/**
 * Check and cross as inline SVG. Unicode ✓ and ✕ are missing from many
 * fonts and render as empty boxes, so meaning-carrying glyphs are drawn.
 */
export function Check({ size = 11 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 12 12"
      aria-hidden="true"
      focusable="false"
      style={{ flex: "none" }}
    >
      <path
        d="M2 6.5l2.6 2.6L10 3.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function Cross({ size = 11 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 12 12"
      aria-hidden="true"
      focusable="false"
      style={{ flex: "none" }}
    >
      <path
        d="M3 3l6 6M9 3l-6 6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** A cross drawn inside an SVG at (x, y), for the search tree. */
export function CrossMark({ x, y, size = 8 }: { x: number; y: number; size?: number }) {
  return (
    <path
      d={`M${x} ${y}l${size} ${size}M${x + size} ${y}l-${size} ${size}`}
      stroke="var(--pruned)"
      strokeWidth="1.6"
      strokeLinecap="round"
    />
  );
}
