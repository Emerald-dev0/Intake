export const WORKSHEET_VERDICTS = ['empty', 'compatible', 'unsuitable'] as const;
export type WorksheetVerdict = (typeof WORKSHEET_VERDICTS)[number];

export interface WorksheetAssessment {
  verdict: WorksheetVerdict;
  reason: string | null;
  existingRows: number;
  existingIds: number;
}

export const SAMPLE_ROWS = 25;

const cell = (value: unknown): string => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '');

function isEmptyRow(row: readonly unknown[] | undefined): boolean {
  return !row || row.every(value => cell(value) === '');
}

// Google omits trailing blanks.
export function headerMatches(header: readonly unknown[], expected: readonly string[]): boolean {
  const actual = header.map(cell);
  while (actual.length && actual[actual.length - 1] === '') actual.pop();
  return actual.length === expected.length && expected.every((title, index) => actual[index] === title.trim());
}

export function assessWorksheet(input: {
  sample: readonly (readonly unknown[])[];
  expectedHeader: readonly string[];
}): WorksheetAssessment {
  const rows = input.sample.filter(row => Array.isArray(row));
  const nonEmpty = rows.filter(row => !isEmptyRow(row));

  if (nonEmpty.length === 0) {
    return { verdict: 'empty', reason: null, existingRows: 0, existingIds: 0 };
  }

  const header = rows[0] ?? [];
  if (headerMatches(header, input.expectedHeader)) {
    const body = nonEmpty.slice(1);
    // An append would move content beyond the table's columns, and that data is not ours to move.
    const width = input.expectedHeader.length;
    const stray = body.some(row => row.slice(width).some(value => cell(value) !== ''));
    if (stray) {
      return {
        verdict: 'unsuitable',
        reason: 'This worksheet has Intake’s header row but also other data in the columns beside it. Choose a worksheet that only holds this form’s responses.',
        existingRows: body.length,
        existingIds: 0,
      };
    }
    const ids = body.filter(row => cell(row[0]) !== '').length;
    return { verdict: 'compatible', reason: null, existingRows: body.length, existingIds: ids };
  }

  if (/^response\s*id$/i.test(cell(header[0]))) {
    return {
      verdict: 'unsuitable',
      reason: 'This worksheet already holds an Intake table, but for a different set of questions. Choose an empty worksheet, or connect a different spreadsheet.',
      existingRows: nonEmpty.length - 1,
      existingIds: 0,
    };
  }

  // A first row that is not ours is refused, whether it is a header, a title or data.
  return {
    verdict: 'unsuitable',
    reason: 'This worksheet already has content of its own in its first rows. Intake will not write into or over it. Choose an empty worksheet, or one it set up before.',
    existingRows: nonEmpty.length,
    existingIds: 0,
  };
}
