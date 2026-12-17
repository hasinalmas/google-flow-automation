/**
 * Lightweight dependency-free CSV & XLSX parser for prompt spreadsheet import.
 * Uses Chrome's native DecompressionStream('deflate-raw') and DOMParser for .xlsx files.
 */

export function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  const src = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function rowsToSheetModel(name, rows) {
  if (!rows || rows.length === 0) return { name, columns: [] };
  const headers = (rows[0] || []).map((h, idx) => String(h ?? '').trim() || `Column ${idx + 1}`);
  const body = rows.slice(1);
  const columns = headers.map((header, colIdx) => {
    const values = body
      .map((r) => String(r[colIdx] ?? '').trim())
      .filter((v) => v !== '');
    const totalLength = values.reduce((acc, v) => acc + v.length, 0);
    return { header, values, totalLength };
  });
  return { name, columns };
}

async function inflateRaw(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const buf = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(buf);
}

async function readZipEntries(buffer) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder('utf-8');

  // Locate End of Central Directory (0x06054b50)
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('Invalid XLSX zip archive');

  const totalEntries = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  let pos = cdOffset;
  const files = new Map();

  for (let i = 0; i < totalEntries; i++) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const compression = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue;
    const lNameLen = view.getUint16(localOffset + 26, true);
    const lExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const compressed = bytes.subarray(dataStart, dataStart + compSize);

    let raw;
    if (compression === 0) {
      raw = compressed;
    } else if (compression === 8) {
      raw = await inflateRaw(compressed);
    } else {
      continue;
    }
    files.set(name, decoder.decode(raw));
  }
  return files;
}

function colRefToIndex(ref) {
  const letters = (ref || '').replace(/[0-9]/g, '');
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

function parseSharedStrings(xmlText) {
  if (!xmlText) return [];
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const sis = Array.from(doc.getElementsByTagName('si'));
  return sis.map((si) => {
    const ts = Array.from(si.getElementsByTagName('t'));
    return ts.map((t) => t.textContent || '').join('');
  });
}

function parseWorksheetXml(xmlText, sharedStrings) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const rowEls = Array.from(doc.getElementsByTagName('row'));
  const rows = [];

  for (const rEl of rowEls) {
    const rowArr = [];
    const cells = Array.from(rEl.getElementsByTagName('c'));
    for (const c of cells) {
      const ref = c.getAttribute('r') || '';
      const colIdx = ref ? colRefToIndex(ref) : rowArr.length;
      const type = c.getAttribute('t');
      let val = '';
      if (type === 'inlineStr') {
        val = Array.from(c.getElementsByTagName('t'))
          .map((t) => t.textContent || '')
          .join('');
      } else {
        const vEl = c.getElementsByTagName('v')[0];
        const raw = vEl ? vEl.textContent || '' : '';
        if (type === 's') {
          const sIdx = parseInt(raw, 10);
          val = sharedStrings[sIdx] ?? '';
        } else {
          val = raw;
        }
      }
      rowArr[colIdx] = val;
    }
    rows.push(rowArr);
  }
  return rows;
}

function parseWorkbookSheets(workbookXml, relsXml) {
  if (!workbookXml) return [];
  const wbDoc = new DOMParser().parseFromString(workbookXml, 'application/xml');
  const relMap = new Map();
  if (relsXml) {
    const relDoc = new DOMParser().parseFromString(relsXml, 'application/xml');
    for (const rel of Array.from(relDoc.getElementsByTagName('Relationship'))) {
      const id = rel.getAttribute('Id');
      const target = rel.getAttribute('Target');
      if (id && target) {
        const normalized = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^xl\//, '')}`;
        relMap.set(id, normalized);
      }
    }
  }
  const sheets = Array.from(wbDoc.getElementsByTagName('sheet'));
  return sheets.map((s, idx) => {
    const name = s.getAttribute('name') || `Sheet ${idx + 1}`;
    const rId = s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
    const path = (rId && relMap.get(rId)) || `xl/worksheets/sheet${idx + 1}.xml`;
    return { name, path };
  });
}

export async function parseSpreadsheetFile(file) {
  const lower = (file.name || '').toLowerCase();
  if (lower.endsWith('.csv') || lower.endsWith('.tsv')) {
    const text = await file.text();
    const normalized = lower.endsWith('.tsv') ? text.replace(/\t/g, ',') : text;
    return [rowsToSheetModel('Sheet 1', parseCsvRows(normalized))];
  }
  if (lower.endsWith('.xlsx')) {
    const files = await readZipEntries(await file.arrayBuffer());
    const sharedStrings = parseSharedStrings(files.get('xl/sharedStrings.xml'));
    const sheetInfos = parseWorkbookSheets(files.get('xl/workbook.xml'), files.get('xl/_rels/workbook.xml.rels'));
    if (sheetInfos.length === 0) {
      const fallbackKeys = Array.from(files.keys()).filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k));
      return fallbackKeys.map((k, i) => rowsToSheetModel(`Sheet ${i + 1}`, parseWorksheetXml(files.get(k), sharedStrings)));
    }
    return sheetInfos
      .filter((s) => files.has(s.path))
      .map((s) => rowsToSheetModel(s.name, parseWorksheetXml(files.get(s.path), sharedStrings)));
  }
  throw new Error('Unsupported spreadsheet format. Please use .csv or .xlsx.');
}
