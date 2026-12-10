// 5x7 bitmap font, so the API needs no browser or native image library.
// Each glyph is five column bytes; the lowest bit is the top row.

/** Printable ASCII order, space to tilde. */
const GLYPHS: string[] = [
  '0000000000',
  '00005f0000',
  '0007000700',
  '147f147f14',
  '242a7f2a12',
  '2313086462',
  '3649552250',
  '0005030000',
  '001c224100',
  '0041221c00',
  '14083e0814',
  '08083e0808',
  '0050300000',
  '0808080808',
  '0060600000',
  '2010080402',
  '3e5149453e',
  '00427f4000',
  '4261514946',
  '2141454b31',
  '1814127f10',
  '2745454539',
  '3c4a494930',
  '0171090503',
  '3649494936',
  '064949291e',
  '0036360000',
  '0056360000',
  '0008142241',
  '1414141414',
  '4122140800',
  '0201510906',
  '324979413e',
  '7e1111117e',
  '7f49494936',
  '3e41414122',
  '7f4141221c',
  '7f49494941',
  '7f09090101',
  '3e41415132',
  '7f0808087f',
  '00417f4100',
  '2040413f01',
  '7f08142241',
  '7f40404040',
  '7f0204027f',
  '7f0408107f',
  '3e4141413e',
  '7f09090906',
  '3e4151215e',
  '7f09192946',
  '4649494931',
  '01017f0101',
  '3f4040403f',
  '1f2040201f',
  '7f2018207f',
  '6314081463',
  '0304780403',
  '6151494543',
  '00007f4141',
  '0204081020',
  '41417f0000',
  '0402010204',
  '4040404040',
  '0001020400',
  '2054545478',
  '7f48444438',
  '3844444420',
  '384444487f',
  '3854545418',
  '087e090102',
  '0c5252523e',
  '7f08040478',
  '00447d4000',
  '2040443d00',
  '7f10284400',
  '00417f4000',
  '7c04180478',
  '7c08040478',
  '3844444438',
  '7c14141408',
  '081414187c',
  '7c08040408',
  '4854545420',
  '043f444020',
  '3c4040207c',
  '1c2040201c',
  '3c4030403c',
  '4428102844',
  '0c5050503c',
  '4464544c44',
  '0008364100',
  '00007f0000',
  '0041360800',
  '08082a1c08',
];

const FONT: number[][] = GLYPHS.map(hex => {
  const columns: number[] = [];
  for (let index = 0; index < 10; index += 2) {
    columns.push(Number.parseInt(hex.slice(index, index + 2), 16));
  }
  return columns;
});

export const GLYPH_WIDTH = 5;
export const GLYPH_HEIGHT = 7;

export function glyph(character: string): number[] | null {
  const code = character.charCodeAt(0);
  if (code < 32 || code > 126) return null;
  return FONT[code - 32];
}

export function measure(text: string, scale: number, spacing = 1): number {
  if (!text) return 0;
  return text.length * (GLYPH_WIDTH * scale + spacing * scale) - spacing * scale;
}

export function drawText(
  target: { set(x: number, y: number, colour: [number, number, number]): void },
  text: string,
  x: number,
  y: number,
  scale: number,
  colour: [number, number, number],
  options: { spacing?: number; bold?: boolean } = {},
): number {
  const spacing = options.spacing ?? 1;
  const step = (GLYPH_WIDTH + spacing) * scale;
  let cursor = x;
  for (const character of text) {
    const columns = glyph(character);
    if (columns) {
      for (let column = 0; column < GLYPH_WIDTH; column += 1) {
        const bits = columns[column];
        for (let row = 0; row < GLYPH_HEIGHT; row += 1) {
          if (!(bits & (1 << row))) continue;
          const left = cursor + column * scale;
          const top = y + row * scale;
          for (let dy = 0; dy < scale; dy += 1) {
            for (let dx = 0; dx < scale; dx += 1) {
              target.set(left + dx, top + dy, colour);
              if (options.bold) target.set(left + dx + scale, top + dy, colour);
            }
          }
        }
      }
    }
    cursor += step;
  }
  return cursor - x;
}

export function wrap(text: string, maxWidth: number, scale: number, spacing = 1): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      const candidate = line ? `${line} ${word}` : word;
      if (measure(candidate, scale, spacing) <= maxWidth || !line) {
        if (measure(candidate, scale, spacing) > maxWidth && !line) {
          let piece = '';
          for (const character of word) {
            if (measure(piece + character, scale, spacing) > maxWidth) {
              lines.push(piece);
              piece = character;
            } else {
              piece += character;
            }
          }
          line = piece;
          continue;
        }
        line = candidate;
      } else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines;
}
