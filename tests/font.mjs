import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseFont, fontLayout } from '../build/web/font.mjs';
const glyphs = parseFont(fs.readFileSync('dist/assets/font_interface.fnt', 'utf8'));
assert.equal(glyphs.size, 95);
const native = JSON.parse(fs.readFileSync('tests/fixtures/font-layout.json', 'utf8'));
for (const sample of native.samples) {
  const draws = fontLayout(
    glyphs,
    sample.text,
    sample.x,
    sample.y,
    sample.size,
    ['left', 'right', 'center'][sample.align],
  );
  assert.equal(draws.length, sample.draws.length);
  for (const [i, draw] of draws.entries()) {
    const expected = sample.draws[i],
      g = draw.glyph;
    assert.deepEqual([g.y, g.x, g.y + g.h, g.x + g.w], expected.rect);
    assert.ok(Math.abs(draw.x - expected.x) < 0.0001, `${sample.text}: glyph ${i} x`);
    assert.equal(draw.y, expected.y, `${sample.text}: glyph ${i} y`);
  }
}
// ARM hgeFont::Render (0x850c), with the UTF-8 bytes supplied by the score-name handler.
for (const [name, align, atlasX, positions] of [
  ['AéB', 'left', [417, 1, 1, 449], [50, 65.5, 72.5999984741211, 74.69999694824219]],
  [
    'A👑B',
    'center',
    [417, 1, 1, 1, 1, 449],
    [22, 37.5, 44.599998474121094, 51.69999694824219, 58.79999542236328, 60.899993896484375],
  ],
  ['A\0B', 'center', [417], [45]],
]) {
  const draws = fontLayout(glyphs, name, 50, 70, 0.7, align);
  assert.deepEqual(
    draws.map((d) => d.glyph.x),
    atlasX,
  );
  assert.deepEqual(
    draws.map((d) => d.x),
    positions,
  );
}
console.log(`Font: ${native.samples.length} original constructor/render traces match.`);
