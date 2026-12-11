import type { GoogleFormResponse } from '../providers/google/client.ts';

export interface ExportQuestion {
  id: string;
  title: string;
}

export interface BuildCsvInput {
  formTitle: string;
  questions: readonly ExportQuestion[];
  responses: readonly GoogleFormResponse[];
  exportedAt: Date;
  siteUrl: string;
}

// Spreadsheets run cells starting with these as formulas. A leading apostrophe stops that
// without changing what the reader sees.
const FORMULA_LEAD = /^[=+\-@\t\r]/;

export function csvCell(value: string): string {
  // A null byte can truncate the file for the reader.
  const text = value.replace(/\u0000/g, '');
  const guarded = FORMULA_LEAD.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

function csvRow(cells: readonly string[]): string {
  return cells.map(cell => csvCell(cell)).join(',');
}

// Not quoted, so it must not contain line breaks or a double quote that would break the line.
function plain(value: string): string {
  return value.replace(/[\r\n\t]+/g, ' ').replace(/"/g, "'").replace(/\u0000/g, '').trim();
}

function preamble(input: BuildCsvInput): string[] {
  return [
    `# Exported from Intake - ${plain(input.siteUrl.replace(/^https?:\/\//, ''))}`,
    `# Form: ${plain(input.formTitle)}`,
    `# Exported: ${input.exportedAt.toISOString()}`,
    '# Answers below are your respondents\' own words, as Google Forms recorded them.',
  ];
}

function headerRow(questions: readonly ExportQuestion[]): string[] {
  return [...METADATA_HEADERS, ...questions.map(question => question.title)];
}

export const METADATA_HEADERS = ['Response ID', 'Submitted at', 'Respondent email'] as const;

// The CSV writer and the Sheets sync both use this, so a value is escaped the same way in both.
export function responseCells(questions: readonly ExportQuestion[], response: GoogleFormResponse): string[] {
  const cells = [response.responseId, response.lastSubmittedTime ?? response.createTime ?? '', response.respondentEmail ?? ''];
  for (const question of questions) {
    const values = response.answers[question.id];
    cells.push(values && values.length ? values.join(', ') : '');
  }
  return cells;
}

export function buildResponsesCsv(input: BuildCsvInput): string {
  const lines = [...preamble(input), csvRow(headerRow(input.questions))];
  for (const response of input.responses) lines.push(csvRow(responseCells(input.questions, response)));
  // CRLF and a final newline so every spreadsheet reads the same file.
  return `${lines.join('\r\n')}\r\n`;
}

export function csvPreamble(input: BuildCsvInput): string {
  return `${[...preamble(input), csvRow(headerRow(input.questions))].join('\r\n')}\r\n`;
}

export function csvResponseLine(questions: readonly ExportQuestion[], response: GoogleFormResponse): string {
  return `${csvRow(responseCells(questions, response))}\r\n`;
}

export function csvFilename(exportedAt: Date): string {
  return `intake-form-responses-${exportedAt.toISOString().slice(0, 10)}.csv`;
}
