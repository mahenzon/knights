type Glyph = { x: number; y: number; w: number; h: number };
export function parseFont(source: string) {
  const glyphs = new Map<string, Glyph>();
  for (const line of source.split(/\r?\n/)) {
    const m = line.match(/^Char="(.*)",(\d+),(\d+),(\d+),(\d+),(-?\d+),(-?\d+)/);
    // The original constructor discards both bearing fields in the font file.
    if (m) glyphs.set(m[1], { x: +m[2], y: +m[3], w: +m[4], h: +m[5] });
  }
  return glyphs;
}

export function fontLayout(
  glyphs: Map<string, Glyph>,
  value: string,
  x: number,
  y: number,
  size = 1,
  align = 'left',
) {
  // The original font indexes a NUL-terminated byte string, including UTF-8 player names.
  const end = value.indexOf('\0');
  if (end !== -1) value = value.slice(0, end);
  if (/\P{ASCII}/u.test(value)) {
    value = Array.from(new TextEncoder().encode(value), (byte) => String.fromCharCode(byte)).join(
      '',
    );
  }
  const draws: { glyph: Glyph; x: number; y: number }[] = [];
  const f = Math.fround,
    lines = value.split('\n'),
    space = glyphs.get(' ');
  size = f(size);
  let lineStep = 0;
  if (lines.length > 1) {
    let height = 0;
    for (const g of glyphs.values()) height = Math.max(height, g.h);
    lineStep = Math.trunc(f(height * size));
  }
  const offsets: number[] = [];
  if (align === 'center' || align === 'right') {
    // Native alignment measures the widest remaining line, including following lines.
    const fallbackWidth = glyphs.get('?')?.w ?? 16;
    let widest = 0;
    for (let i = lines.length - 1; i >= 0; i--) {
      let width = 0;
      for (const ch of lines[i]) width += (glyphs.get(ch)?.w ?? fallbackWidth) - 16;
      widest = Math.max(widest, width);
      const scaled = f(widest * size);
      offsets[i] = align === 'center' ? Math.trunc(scaled / 2) : scaled;
    }
  }
  for (let i = 0; i < lines.length; i++) {
    let cursor = f(x - (offsets[i] ?? 0));
    for (const ch of lines[i]) {
      const g = glyphs.get(ch) ?? space;
      if (!g) continue;
      if (g === space) cursor = f(cursor + 5);
      draws.push({ glyph: g, x: cursor, y });
      // Application initialization sets tracking to -16 for all three font aliases.
      cursor = f(cursor + f((g.w - 16) * size));
    }
    y = f(y + lineStep);
  }
  return draws;
}
