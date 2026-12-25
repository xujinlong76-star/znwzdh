/** 从写 SQL 中识别受影响的搜索相关表名（自 repository.ts 拆分，行数棘轮治理）。 */
const SEARCH_TABLE_WRITE_RE =
  /\b(?:insert\s+into|update|delete\s+from|replace\s+into)\s+"?(sites|tags|tag_aliases|categories|site_tags)\b/i;

export function extractChangedSearchTable(sqlText: string): string | null {
  const m = SEARCH_TABLE_WRITE_RE.exec(sqlText);
  return m ? m[1]!.toLowerCase() : null;
}
