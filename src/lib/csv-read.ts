/**
 * RFC 4180 reader for operator uploads (resi, products). The writer is
 * `csvField` in order-export.ts; this reads what a spreadsheet saves: comma or
 * semicolon (Excel in an Indonesian locale writes `;`), quoted fields with
 * doubled quotes, CRLF or LF, and a UTF-8 byte order mark.
 *
 * Bounded: a file over `CSV_MAX_ROWS` data rows or `CSV_MAX_BYTES` is refused
 * whole rather than read in part. A value the writer guarded with a leading
 * `'` (CSV injection) is read back without it.
 */
export const CSV_MAX_ROWS = 1000;
export const CSV_MAX_BYTES = 1_000_000;

export type CsvTable = { header: string[]; rows: string[][] };
export type CsvRead = { ok: true; table: CsvTable } | { ok: false; error: string };

export function readCsv(raw: string): CsvRead {
  if (raw.length > CSV_MAX_BYTES) return { ok: false, error: "File lebih dari 1 MB." };
  const text = raw.replace(/^\uFEFF/, "");
  const firstLine = text.slice(0, text.search(/\r?\n|$/));
  const delimiter = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";

  const records: string[][] = [];
  let field = "";
  let record: string[] = [];
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else quoted = false;
      } else field += char;
      continue;
    }
    if (char === '"' && field === "") quoted = true;
    else if (char === delimiter) {
      record.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      record.push(field);
      records.push(record);
      record = [];
      field = "";
    } else field += char;
  }
  if (quoted) return { ok: false, error: "Ada tanda kutip yang tidak ditutup." };
  if (field !== "" || record.length > 0) {
    record.push(field);
    records.push(record);
  }

  const nonEmpty = records.filter((row) => row.some((cell) => cell.trim() !== ""));
  if (nonEmpty.length === 0) return { ok: false, error: "File kosong." };
  const [headerRow, ...dataRows] = nonEmpty;
  if (dataRows.length === 0) return { ok: false, error: "File tidak memiliki baris data." };
  if (dataRows.length > CSV_MAX_ROWS) return { ok: false, error: `Maksimal ${CSV_MAX_ROWS} baris per file.` };
  const clean = (cell: string) => cell.trim().replace(/^'(?=[=+\-@\t\r])/, "");
  return {
    ok: true,
    table: {
      header: headerRow.map((cell) => clean(cell).toLowerCase()),
      rows: dataRows.map((row) => row.map(clean)),
    },
  };
}

/** Column index by any of its accepted names, or -1. */
export function columnIndex(header: string[], names: readonly string[]): number {
  return header.findIndex((cell) => names.includes(cell));
}
