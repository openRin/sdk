export type SqlDmlOp = "INSERT" | "UPDATE" | "DELETE" | "REPLACE";

export interface ParsedInsertRow {
  values: string[];
  placeholderOffset: number;
}

export interface ParsedSqlDml {
  op: SqlDmlOp;
  table: string;
  setColumns: string[];
  insertColumns: string[];
  insertValues: string[];
  insertValueRows?: ParsedInsertRow[];
  whereClause: string;
}

const SQL_KEYWORDS = new Set(
  "select from where join inner left right full outer cross natural on and or as set values into order group limit offset having union returning conflict do nothing update insert delete replace with recursive distinct all case when then else end null not is in like exists coalesce".split(
    " ",
  ),
);

/** Replace SQL comments and single-quoted literals with placeholders while keeping `?` positions intact. */
export function stripSqlCommentsAndLiterals(sql: string): {
  stripped: string;
  stringLiterals: string[];
} {
  let out = "";
  const stringLiterals: string[] = [];
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i]!;
    const next = sql[i + 1];
    if (ch === "-" && next === "-") {
      while (i < sql.length && sql[i] !== "\n") i += 1;
      out += " ";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) i += 1;
      i += 2;
      out += " ";
      continue;
    }
    if (ch === "'") {
      let lit = "";
      i += 1;
      while (i < sql.length) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            lit += "'";
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        lit += sql[i]!;
        i += 1;
      }
      out += `'__STR_${stringLiterals.length}__'`;
      stringLiterals.push(lit);
      continue;
    }
    out += ch;
    i += 1;
  }
  return { stripped: out, stringLiterals };
}

export function normalizeSqlIdent(raw: string): string {
  return raw.replace(/^[`"[]|[`"\]]$/g, "").toLowerCase();
}

export function extractCteNames(stripped: string): Set<string> {
  const ctes = new Set<string>();
  const trimmed = stripped.trimStart();
  if (!/^WITH\b/i.test(trimmed)) return ctes;
  let pos = trimmed.length - trimmed.replace(/^WITH(?:\s+RECURSIVE)?\s+/i, "").length;
  while (pos < trimmed.length) {
    const m = /^([`"[]?[A-Za-z_][A-Za-z0-9_]*[`"\]]?)(?:\s*\([^)]*\))?\s+AS\s*\(/i.exec(
      trimmed.slice(pos),
    );
    if (!m) break;
    ctes.add(normalizeSqlIdent(m[1]!));
    pos += m[0].length;
    let depth = 1;
    while (pos < trimmed.length && depth > 0) {
      if (trimmed[pos] === "(") depth += 1;
      else if (trimmed[pos] === ")") depth -= 1;
      pos += 1;
    }
    const commaMatch = /^\s*,\s*/.exec(trimmed.slice(pos));
    if (!commaMatch) break;
    pos += commaMatch[0].length;
  }
  return ctes;
}

export function extractReadTables(stripped: string): string[] {
  const ctes = extractCteNames(stripped);
  const tables = new Set<string>();
  const re = /\b(?:FROM|JOIN)\s+([`"[]?[A-Za-z_][A-Za-z0-9_]*[`"\]]?)/gi;
  for (let m = re.exec(stripped); m; m = re.exec(stripped)) {
    const name = normalizeSqlIdent(m[1]!);
    if (name && !ctes.has(name) && !SQL_KEYWORDS.has(name)) tables.add(name);
  }
  return [...tables];
}

export function countPlaceholders(fragment: string): number {
  let count = 0;
  for (let i = 0; i < fragment.length; i += 1) {
    if (fragment[i] === "?") count += 1;
  }
  return count;
}

export function resolveBoundOrLiteral(
  token: string,
  placeholderOffset: number,
  params: readonly unknown[],
  stringLiterals: readonly string[],
): unknown {
  const trimmed = token.trim();
  if (trimmed === "?") return params[placeholderOffset];
  const litMatch = /^'__STR_(\d+)__'$/.exec(trimmed);
  if (litMatch) return stringLiterals[Number(litMatch[1])];
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return undefined;
}

export function readWhereEqualityValue(
  stripped: string,
  column: string,
  params: readonly unknown[],
  stringLiterals: readonly string[],
  searchAfterSet = false,
): unknown {
  const minIdx = searchAfterSet ? Math.max(0, stripped.search(/\bWHERE\b/i)) : 0;
  const sub = stripped.slice(minIdx);
  const re = new RegExp(
    `\\b(?:[A-Za-z_][A-Za-z0-9_]*\\.)?${column}\\s*=\\s*(\\?|'__STR_\\d+__'|-?\\d+)`,
    "i",
  );
  const match = re.exec(sub);
  if (!match) return undefined;
  return resolveBoundOrLiteral(
    match[1]!,
    countPlaceholders(stripped.slice(0, minIdx + match.index)),
    params,
    stringLiterals,
  );
}

export function readWhereInValues(
  stripped: string,
  column: string,
  params: readonly unknown[],
  stringLiterals: readonly string[],
): unknown[] | null {
  const re = new RegExp(`\\b(?:[A-Za-z_][A-Za-z0-9_]*\\.)?${column}\\s+IN\\s*\\(([^)]+)\\)`, "i");
  const match = re.exec(stripped);
  if (!match) return null;
  const inner = match[1]!;
  const openParenOffset = match.index + match[0].indexOf("(") + 1;
  let offset = countPlaceholders(stripped.slice(0, openParenOffset));
  const values: unknown[] = [];
  for (const part of inner.split(",")) {
    const token = part.trim();
    if (!token) continue;
    const resolved = resolveBoundOrLiteral(token, offset, params, stringLiterals);
    if (token === "?") offset += 1;
    if (resolved !== undefined) values.push(resolved);
  }
  return values.length > 0 ? values : null;
}

function splitTopLevelCommas(segment: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    if (ch === "(") depth += 1;
    else if (ch === ")" && depth > 0) depth -= 1;
    else if (ch === "," && depth === 0) {
      parts.push(segment.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = segment.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

export function parseSqlDml(stripped: string): ParsedSqlDml | null {
  const ins =
    /\b(INSERT|REPLACE)(?:\s+OR\s+[A-Z]+)?\s+INTO\s+([`"[]?[A-Za-z_][A-Za-z0-9_]*[`"\]]?)(?:\s*\(([^)]*)\))?/i.exec(
      stripped,
    );
  if (ins) {
    const insertColumns = ins[3] ? splitTopLevelCommas(ins[3]).map(normalizeSqlIdent) : [];
    const insertValueRows: ParsedInsertRow[] = [];
    const valuesIdx = stripped.search(/\bVALUES\s*\(/i);
    if (valuesIdx >= 0) {
      let openIdx = stripped.indexOf("(", valuesIdx);
      while (openIdx >= 0) {
        let depth = 1;
        let pos = openIdx + 1;
        while (pos < stripped.length && depth > 0) {
          if (stripped[pos] === "(") depth += 1;
          else if (stripped[pos] === ")") depth -= 1;
          pos += 1;
        }
        if (depth !== 0) break;
        insertValueRows.push({
          values: splitTopLevelCommas(stripped.slice(openIdx + 1, pos - 1)),
          placeholderOffset: countPlaceholders(stripped.slice(0, openIdx + 1)),
        });
        const nextTupleMatch = /^\s*,\s*\(/.exec(stripped.slice(pos));
        if (!nextTupleMatch) break;
        openIdx = pos + nextTupleMatch[0].length - 1;
      }
    }
    return {
      op: ins[1]!.toUpperCase() as SqlDmlOp,
      table: normalizeSqlIdent(ins[2]!),
      setColumns: [],
      insertColumns,
      insertValues: insertValueRows[0]?.values ?? [],
      ...(insertValueRows.length > 0 ? { insertValueRows } : {}),
      whereClause: "",
    };
  }
  const upd = /\bUPDATE(?:\s+OR\s+[A-Z]+)?\s+([`"[]?[A-Za-z_][A-Za-z0-9_]*[`"\]]?)\s+SET\s+/i.exec(
    stripped,
  );
  if (upd) {
    const afterSet = stripped.slice(upd.index + upd[0].length);
    const stopIdx = afterSet.search(/\b(?:WHERE|RETURNING|ORDER\s+BY|LIMIT)\b/i);
    const setSegment = stopIdx >= 0 ? afterSet.slice(0, stopIdx) : afterSet;
    const whereMatch = /\bWHERE\s+([\s\S]*?)(?:\bRETURNING\b|\bORDER\s+BY\b|\bLIMIT\b|$)/i.exec(
      afterSet,
    );
    const setColumns: string[] = [];
    for (const part of splitTopLevelCommas(setSegment)) {
      const eq = part.indexOf("=");
      if (eq > 0) {
        const col = normalizeSqlIdent(part.slice(0, eq).trim().split(".").pop() ?? "");
        if (col) setColumns.push(col);
      }
    }
    return {
      op: "UPDATE",
      table: normalizeSqlIdent(upd[1]!),
      setColumns,
      insertColumns: [],
      insertValues: [],
      whereClause: whereMatch?.[1] ?? "",
    };
  }
  const del = /\bDELETE\s+FROM\s+([`"[]?[A-Za-z_][A-Za-z0-9_]*[`"\]]?)/i.exec(stripped);
  if (del) {
    const afterFrom = stripped.slice(del.index + del[0].length);
    const whereMatch = /\bWHERE\s+([\s\S]*?)(?:\bRETURNING\b|\bORDER\s+BY\b|\bLIMIT\b|$)/i.exec(
      afterFrom,
    );
    return {
      op: "DELETE",
      table: normalizeSqlIdent(del[1]!),
      setColumns: [],
      insertColumns: [],
      insertValues: [],
      whereClause: whereMatch?.[1] ?? "",
    };
  }
  return null;
}

export function extractSelectColumnsForTable(stripped: string, tableName: string): string[] | null {
  const selectMatch = /^\s*(?:WITH[\s\S]*?)?\bSELECT(?:\s+DISTINCT)?\s+([\s\S]*?)\bFROM\b/i.exec(
    stripped,
  );
  if (!selectMatch) return null;
  const list = selectMatch[1]!.trim();
  if (list === "*" || /\b\*\b/.test(list) || list.endsWith(".*")) return null;
  const cols = new Set<string>();
  const aliasMatch = new RegExp(
    `\\b(?:FROM|JOIN)\\s+${tableName}(?:\\s+(?:AS\\s+)?([A-Za-z_][A-Za-z0-9_]*))?`,
    "i",
  ).exec(stripped);
  const alias =
    aliasMatch?.[1] && !SQL_KEYWORDS.has(aliasMatch[1].toLowerCase())
      ? aliasMatch[1].toLowerCase()
      : null;
  for (const raw of splitTopLevelCommas(list)) {
    const expr = raw.replace(/\s+AS\s+[`"[]?[A-Za-z_][A-Za-z0-9_]*[`"\]]?$/i, "").trim();
    const dotMatch = /^([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)$/.exec(expr);
    if (dotMatch) {
      const qual = dotMatch[1]!.toLowerCase();
      if (qual === tableName || (alias && qual === alias)) cols.add(dotMatch[2]!.toLowerCase());
      continue;
    }
    const bareMatch = /^([`"[]?[A-Za-z_][A-Za-z0-9_]*[`"\]]?)$/.exec(expr);
    if (bareMatch) cols.add(normalizeSqlIdent(bareMatch[1]!));
  }
  return cols.size > 0 ? [...cols] : null;
}
