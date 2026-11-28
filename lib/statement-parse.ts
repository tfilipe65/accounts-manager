// Reading a bank statement file (CSV or Excel .xlsx) into plain lines: date, description, amount (+ money in,
// - money out) and, when the bank gives it, the running balance. Runs in the browser, so the file never has to be
// uploaded anywhere. Works out which column is which; the person can correct that before anything is saved.

export type StatementLine = { date: string; description: string; amount: number; balance: number | null };

export type ColumnMapping = {
  headerRow: number; // index of the header row, -1 when the file has none
  date: number;
  description: number;
  amount: number; // -1 when debit and credit are separate columns
  debit: number; // -1 when there is a single amount column
  credit: number;
  balance: number; // -1 when the file has no balance column
};

// ---------------------------------------------------------------- text helpers

export function normalizeText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Words that say what a line is about (no short words or pure numbers), for matching a line to earlier ones. */
export function keywords(s: string): string[] {
  return [...new Set(normalizeText(s).split(" ").filter((w) => w.length >= 3 && !/^\d+$/.test(w)))];
}

/** Same line twice in one file is told apart by its position among identical lines. */
export function lineHashes(lines: { date: string; description: string; amount: number }[]): string[] {
  const seen = new Map<string, number>();
  return lines.map((l) => {
    const base = `${l.date}|${l.amount.toFixed(2)}|${normalizeText(l.description)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return `${base}|${n}`;
  });
}

// ---------------------------------------------------------------- CSV

export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  // delimiter: the one that appears most in the first lines, outside quotes
  const sample = src.split(/\r?\n/).filter((l) => l.trim() !== "").slice(0, 8);
  const count = (d: string) => sample.reduce((s, l) => s + (l.replace(/"[^"]*"/g, "").split(d).length - 1), 0);
  const delim = [";", "\t", ",", "|"].map((d) => ({ d, n: count(d) })).sort((a, b) => b.n - a.n)[0];
  const d = delim.n > 0 ? delim.d : ";";

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === d) {
      row.push(cell.trim());
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell.trim());
      cell = "";
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell.trim());
  if (row.some((x) => x !== "")) rows.push(row);
  return rows;
}

// ---------------------------------------------------------------- Excel (.xlsx is a zip of XML files)

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function unzip(buf: ArrayBuffer): Promise<Map<string, () => Promise<string>>> {
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 70000); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("This does not look like an Excel (.xlsx) file.");
  const entries = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const files = new Map<string, () => Promise<string>>();
  for (let e = 0; e < entries; e++) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const method = view.getUint16(p + 10, true);
    const csize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
    files.set(name, async () => {
      const dataStart = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const raw = bytes.subarray(dataStart, dataStart + csize);
      const out = method === 0 ? raw : await inflateRaw(raw);
      return new TextDecoder("utf-8").decode(out);
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

const colIndex = (ref: string) => {
  const letters = ref.replace(/[0-9]/g, "");
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

export async function readXlsx(buf: ArrayBuffer): Promise<string[][]> {
  const files = await unzip(buf);
  const parse = (xml: string) => new DOMParser().parseFromString(xml, "application/xml");
  const strings: string[] = [];
  const ss = files.get("xl/sharedStrings.xml");
  if (ss) {
    const doc = parse(await ss());
    for (const si of Array.from(doc.getElementsByTagName("si"))) strings.push(Array.from(si.getElementsByTagName("t")).map((t) => t.textContent ?? "").join(""));
  }
  const sheetName = [...files.keys()].filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((a, b) => Number(a.match(/\d+/g)!.pop()) - Number(b.match(/\d+/g)!.pop()))[0];
  if (!sheetName) throw new Error("No sheet found in this Excel file.");
  const doc = parse(await files.get(sheetName)!());
  const rows: string[][] = [];
  for (const r of Array.from(doc.getElementsByTagName("row"))) {
    const out: string[] = [];
    for (const c of Array.from(r.getElementsByTagName("c"))) {
      const idx = colIndex(c.getAttribute("r") ?? "A1");
      const type = c.getAttribute("t");
      const v = c.getElementsByTagName("v")[0]?.textContent ?? "";
      let value = v;
      if (type === "s") value = strings[Number(v)] ?? "";
      else if (type === "inlineStr") value = Array.from(c.getElementsByTagName("t")).map((t) => t.textContent ?? "").join("");
      out[idx] = value.trim();
    }
    for (let i = 0; i < out.length; i++) if (out[i] === undefined) out[i] = "";
    if (out.some((x) => x !== "")) rows.push(out);
  }
  return rows;
}

// ---------------------------------------------------------------- values

export function parseDate(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  const ymd = (y: number, m: number, d: number) => {
    if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
    return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  };
  let m = s.match(/^(\d{4})[/\-. ](\d{1,2})[/\-. ](\d{1,2})/);
  if (m) return ymd(Number(m[1]), Number(m[2]), Number(m[3]));
  m = s.match(/^(\d{1,2})[/\-. ](\d{1,2})[/\-. ](\d{2,4})/);
  if (m) return ymd(Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3]), Number(m[2]), Number(m[1]));
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const serial = Number(s);
    if (serial > 25000 && serial < 80000) {
      const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000);
      return ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    }
  }
  return null;
}

export function parseAmount(raw: string): number | null {
  let s = raw.replace(/[\s ]/g, "").replace(/eur|€/gi, "");
  if (!s || s === "-") return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  if (/-$/.test(s)) {
    neg = true;
    s = s.slice(0, -1);
  }
  if (/^[-−]/.test(s)) {
    neg = !neg;
    s = s.slice(1);
  }
  if (/^\+/.test(s)) s = s.slice(1);
  if (!/^[\d.,]+$/.test(s)) return null;
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  let normalized: string;
  if (lastComma >= 0 && lastDot >= 0) {
    const dec = lastComma > lastDot ? "," : ".";
    normalized = dec === "," ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (lastComma >= 0) {
    normalized = /,\d{1,2}$/.test(s) && s.split(",").length === 2 ? s.replace(",", ".") : s.replace(/,/g, "");
  } else if (lastDot >= 0) {
    const parts = s.split(".");
    normalized = parts.length > 2 || (parts.length === 2 && /^\d{3}$/.test(parts[1]) && parts[0].length <= 3 && !/^0/.test(parts[0]) && false) ? s.replace(/\./g, "") : s;
  } else normalized = s;
  const n = Number(normalized);
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

// ---------------------------------------------------------------- finding the columns

const HEADER = {
  date: /(^|\W)(data|date|dt)(\W|$)/i,
  dateBad: /valor|value|valuta/i,
  description: /descri|movimento|detalhe|details|memo|narrat|refer|particul/i,
  amount: /montante|valor|amount|importe|quantia/i,
  debit: /d[eé]bito|debit|sa[ií]da|saidas|withdraw|paid out|money out/i,
  credit: /cr[eé]dito|credit|entrada|deposit|paid in|money in/i,
  balance: /saldo|balance/i,
};

export function guessMapping(rows: string[][]): ColumnMapping {
  const width = Math.max(0, ...rows.slice(0, 40).map((r) => r.length));
  const blank: ColumnMapping = { headerRow: -1, date: -1, description: -1, amount: -1, debit: -1, credit: -1, balance: -1 };
  if (rows.length === 0) return blank;

  // the header row: the first row that names a date and an amount (or debit/credit) column
  let headerRow = -1;
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const r = rows[i];
    const hasDate = r.some((c) => HEADER.date.test(c) && !HEADER.dateBad.test(c)) || r.some((c) => HEADER.date.test(c));
    const hasMoney = r.some((c) => HEADER.amount.test(c) || HEADER.debit.test(c) || HEADER.credit.test(c));
    if (hasDate && hasMoney) {
      headerRow = i;
      break;
    }
  }
  const header = headerRow >= 0 ? rows[headerRow] : [];
  const data = rows.slice(headerRow + 1, headerRow + 40);
  const find = (re: RegExp, not?: RegExp, skip: number[] = []) => header.findIndex((c, i) => !skip.includes(i) && re.test(c) && !(not && not.test(c)));

  const m = { ...blank, headerRow };
  m.date = find(HEADER.date, HEADER.dateBad);
  if (m.date < 0) m.date = find(HEADER.date);
  if (m.date < 0) {
    for (let c = 0; c < width; c++) {
      const vals = data.map((r) => r[c] ?? "").filter((x) => x !== "");
      if (vals.length > 0 && vals.filter((x) => parseDate(x)).length / vals.length >= 0.7) {
        m.date = c;
        break;
      }
    }
  }
  m.balance = find(HEADER.balance);
  m.debit = find(HEADER.debit, undefined, [m.balance]);
  m.credit = find(HEADER.credit, undefined, [m.balance, m.debit]);
  if (m.debit < 0 || m.credit < 0) {
    m.debit = -1;
    m.credit = -1;
    m.amount = find(HEADER.amount, HEADER.balance, [m.balance]);
  }
  m.description = find(HEADER.description, HEADER.amount, [m.date, m.amount, m.balance, m.debit, m.credit]);
  if (m.description < 0) {
    // the column with the most text that is not a date or a number
    let best = -1;
    let bestLen = 0;
    for (let c = 0; c < width; c++) {
      if ([m.date, m.amount, m.balance, m.debit, m.credit].includes(c)) continue;
      const vals = data.map((r) => r[c] ?? "").filter((x) => x !== "" && parseAmount(x) == null && !parseDate(x));
      const avg = vals.length ? vals.reduce((s, x) => s + x.length, 0) / vals.length : 0;
      if (avg > bestLen) {
        bestLen = avg;
        best = c;
      }
    }
    m.description = best;
  }
  if (m.amount < 0 && m.debit < 0) {
    // no names to go by: the numeric column that is not the balance
    for (let c = 0; c < width; c++) {
      if ([m.date, m.description, m.balance].includes(c)) continue;
      const vals = data.map((r) => r[c] ?? "").filter((x) => x !== "");
      if (vals.length > 0 && vals.filter((x) => parseAmount(x) != null).length / vals.length >= 0.7) {
        m.amount = c;
        break;
      }
    }
  }
  return m;
}

export function applyMapping(rows: string[][], m: ColumnMapping): StatementLine[] {
  const out: StatementLine[] = [];
  if (m.date < 0 || m.description < 0) return out;
  for (const r of rows.slice(m.headerRow + 1)) {
    const date = parseDate(r[m.date] ?? "");
    if (!date) continue; // totals, notes, blank lines
    let amount: number | null = null;
    if (m.amount >= 0) amount = parseAmount(r[m.amount] ?? "");
    else if (m.debit >= 0 || m.credit >= 0) {
      const d = m.debit >= 0 ? parseAmount(r[m.debit] ?? "") : null;
      const c = m.credit >= 0 ? parseAmount(r[m.credit] ?? "") : null;
      if (d != null || c != null) amount = Math.abs(c ?? 0) - Math.abs(d ?? 0);
    }
    if (amount == null || Math.abs(amount) < 0.005) continue;
    out.push({
      date,
      description: (r[m.description] ?? "").replace(/\s+/g, " ").trim(),
      amount: Math.round(amount * 100) / 100,
      balance: m.balance >= 0 ? parseAmount(r[m.balance] ?? "") : null,
    });
  }
  return out;
}

/** The balance after the chronologically last line, when the file shows balances. */
export function closingBalanceOf(lines: StatementLine[]): number | null {
  const withBalance = lines.filter((l) => l.balance != null);
  if (withBalance.length === 0) return null;
  const ascending = lines[0].date <= lines[lines.length - 1].date;
  return (ascending ? withBalance[withBalance.length - 1] : withBalance[0]).balance;
}
