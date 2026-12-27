import type { QueryResult, CellValue } from '../types/db';

export interface PlanNode {
  id: string | number;
  parentId?: string | number | null;
  nodeType: string;
  relation?: string;
  cost?: {
    startup?: number;
    total?: number;
    raw?: string;
  };
  estimatedRows?: number;
  actualRows?: number;
  actualTime?: string;
  filter?: string;
  detail: string;
  level: number;
  isIndex: boolean;
  isSeqScan: boolean;
  children?: PlanNode[];
}

export interface ParsedPlan {
  nodes: PlanNode[];
  totalCost?: string;
  estimatedRows?: number;
  actualRows?: number;
  planningTime?: string;
  executionTime?: string;
  hasIndexScan: boolean;
  hasSeqScan: boolean;
}

export function extractCellString(val: CellValue): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    if ('Text' in val && typeof val.Text === 'string') return val.Text;
    if ('String' in val && typeof val.String === 'string') return val.String;
    if ('Integer' in val) return String(val.Integer);
    if ('Float' in val) return String(val.Float);
    if ('Number' in val) return String(val.Number);
    if ('Json' in val) return typeof val.Json === 'string' ? val.Json : JSON.stringify(val.Json);
    return JSON.stringify(val);
  }
  return String(val);
}

export function parseExecutionPlan(
  planResult: QueryResult | null,
  driver?: string
): ParsedPlan {
  if (!planResult || !planResult.rows || planResult.rows.length === 0) {
    return {
      nodes: [],
      hasIndexScan: false,
      hasSeqScan: false,
    };
  }

  const d = (driver || '').toLowerCase();

  // Try parsing SQLite EXPLAIN QUERY PLAN (id, parent, notused, detail)
  if (d.includes('sqlite') || (planResult.columns.length >= 4 && planResult.columns.some(c => c.name.toLowerCase() === 'detail'))) {
    return parseSqlitePlan(planResult);
  }

  // Try parsing MySQL/MariaDB tabular EXPLAIN / ANALYZE output
  const colNamesLower = planResult.columns.map((c) => c.name.toLowerCase());
  if (
    (d.includes('mysql') || d.includes('mariadb') || colNamesLower.includes('r_rows')) &&
    colNamesLower.includes('select_type') &&
    colNamesLower.includes('table')
  ) {
    return parseMysqlTabularPlan(planResult);
  }

  // Extract raw lines from table rows
  const planLines = planResult.rows.map((row) => row.map(extractCellString).join(' '));
  const fullText = planLines.join('\n').trim();

  // Check if output is Postgres JSON, DuckDB JSON, or MySQL JSON
  if (fullText.startsWith('[') || fullText.startsWith('{')) {
    try {
      const parsedJson = JSON.parse(fullText);
      if (Array.isArray(parsedJson) && parsedJson[0]?.Plan) {
        return parsePostgresJsonPlan(parsedJson[0].Plan, parsedJson[0]);
      }
      if (Array.isArray(parsedJson) && parsedJson[0]?.name && Array.isArray(parsedJson[0]?.children)) {
        return parseDuckdbJsonPlan(parsedJson[0]);
      }
      if (!Array.isArray(parsedJson) && parsedJson?.name && Array.isArray(parsedJson?.children)) {
        return parseDuckdbJsonPlan(parsedJson);
      }
    } catch {
      // Fallback to text parser below
    }
  }

  // DuckDB default EXPLAIN returns 2 columns: (explain_key, explain_value)
  if (
    d.includes('duckdb') ||
    (planResult.columns.length === 2 &&
      planResult.columns[0]?.name.toLowerCase() === 'explain_key')
  ) {
    const explainLines = planResult.rows
      .map((row) => extractCellString(row[1] ?? row[0]))
      .join('\n')
      .split('\n');
    return parseTextPlan(explainLines);
  }

  return parseTextPlan(planLines);
}

function parseMysqlTabularPlan(planResult: QueryResult): ParsedPlan {
  const colIndex = new Map<string, number>();
  planResult.columns.forEach((col, idx) => {
    colIndex.set(col.name.toLowerCase(), idx);
  });

  const getVal = (row: CellValue[], name: string): string => {
    const idx = colIndex.get(name);
    if (idx === undefined || idx >= row.length) return '';
    return extractCellString(row[idx]).trim();
  };

  const nodes: PlanNode[] = [];
  let hasIndexScan = false;
  let hasSeqScan = false;
  let estimatedRows: number | undefined;
  let actualRows: number | undefined;

  for (let i = 0; i < planResult.rows.length; i++) {
    const row = planResult.rows[i];
    const selectType = getVal(row, 'select_type');
    const table = getVal(row, 'table');
    const accessType = getVal(row, 'type');
    const key = getVal(row, 'key');
    const rowsStr = getVal(row, 'rows');
    const rRowsStr = getVal(row, 'r_rows');
    const extra = getVal(row, 'extra');

    const est = rowsStr !== '' ? Number(rowsStr) : NaN;
    const act = rRowsStr !== '' ? Number(rRowsStr) : NaN;
    const rowEst = Number.isFinite(est) ? est : undefined;
    const rowAct = Number.isFinite(act) ? act : undefined;

    if (rowEst !== undefined) {
      estimatedRows = (estimatedRows ?? 0) + rowEst;
    }
    if (rowAct !== undefined) {
      actualRows = (actualRows ?? 0) + rowAct;
    }

    const isSeq = accessType.toUpperCase() === 'ALL';
    const isIdx =
      Boolean(key) ||
      ['ref', 'eq_ref', 'range', 'index', 'const', 'system', 'fulltext'].includes(
        accessType.toLowerCase()
      );
    if (isSeq) hasSeqScan = true;
    if (isIdx) hasIndexScan = true;

    const detailParts = [
      selectType ? `${selectType}:` : '',
      table || '(table)',
      accessType ? `[${accessType}]` : '',
      key ? `key=${key}` : '',
      rowAct !== undefined ? `actual_rows=${rowAct}` : '',
      extra ? `(${extra})` : '',
    ].filter(Boolean);

    nodes.push({
      id: i + 1,
      parentId: i === 0 ? null : i,
      nodeType: accessType || selectType || 'Scan',
      relation: table || undefined,
      estimatedRows: rowEst,
      actualRows: rowAct,
      detail: detailParts.join(' '),
      level: i === 0 ? 0 : 1,
      isIndex: isIdx,
      isSeqScan: isSeq,
    });
  }

  return {
    nodes,
    estimatedRows,
    actualRows,
    executionTime: planResult.execution_time_ms > 0 ? `${planResult.execution_time_ms} ms` : undefined,
    hasIndexScan,
    hasSeqScan,
  };
}

function parseSqlitePlan(planResult: QueryResult): ParsedPlan {
  const nodes: PlanNode[] = [];
  const parentMap = new Map<number, number>();
  let hasIndexScan = false;
  let hasSeqScan = false;

  for (let i = 0; i < planResult.rows.length; i++) {
    const row = planResult.rows[i];
    const idVal = Number(extractCellString(row[0]));
    const parentVal = Number(extractCellString(row[1]));
    const detail = extractCellString(row[3] || row[row.length - 1]);

    parentMap.set(idVal, parentVal);

    // Compute hierarchy level
    let level = 0;
    let curr = parentVal;
    while (curr !== 0 && parentMap.has(curr) && level < 10) {
      level++;
      curr = parentMap.get(curr)!;
    }

    const isIndex =
      detail.toLowerCase().includes('using index') ||
      detail.toLowerCase().includes('search');
    const isSeq =
      detail.toLowerCase().includes('scan table') ||
      (detail.toLowerCase().includes('scan') && !isIndex);

    if (isIndex) hasIndexScan = true;
    if (isSeq) hasSeqScan = true;

    nodes.push({
      id: idVal,
      parentId: parentVal === 0 ? null : parentVal,
      nodeType: detail,
      detail,
      level,
      isIndex,
      isSeqScan: isSeq,
    });
  }

  return {
    nodes,
    hasIndexScan,
    hasSeqScan,
  };
}

function parsePostgresJsonPlan(
  planObj: Record<string, unknown>,
  rootObj?: Record<string, unknown>
): ParsedPlan {
  const nodes: PlanNode[] = [];
  let hasIndexScan = false;
  let hasSeqScan = false;

  function traverse(obj: Record<string, unknown>, level: number, parentId: string | null) {
    const nodeId = `node_${nodes.length + 1}`;
    const nodeType = typeof obj['Node Type'] === 'string' ? obj['Node Type'] : 'Operation';
    const relation =
      typeof obj['Relation Name'] === 'string'
        ? obj['Relation Name']
        : typeof obj['Alias'] === 'string'
        ? obj['Alias']
        : undefined;
    const totalCost = typeof obj['Total Cost'] === 'number' ? obj['Total Cost'] : undefined;
    const startupCost = typeof obj['Startup Cost'] === 'number' ? obj['Startup Cost'] : undefined;
    const planRows = typeof obj['Plan Rows'] === 'number' ? obj['Plan Rows'] : undefined;
    const actualRows = typeof obj['Actual Rows'] === 'number' ? obj['Actual Rows'] : undefined;
    const actualTime = obj['Actual Total Time'] !== undefined ? `${obj['Actual Total Time']} ms` : undefined;
    const filter = typeof obj['Filter'] === 'string' ? obj['Filter'] : undefined;

    const isIndex = nodeType.toLowerCase().includes('index') || nodeType.toLowerCase().includes('search');
    const isSeq = nodeType.toLowerCase().includes('seq scan') || nodeType.toLowerCase().includes('scan');

    if (isIndex) hasIndexScan = true;
    if (isSeq) hasSeqScan = true;

    const detail = relation ? `${nodeType} on ${relation}` : nodeType;

    nodes.push({
      id: nodeId,
      parentId,
      nodeType,
      relation,
      cost: {
        startup: startupCost,
        total: totalCost,
        raw: totalCost !== undefined ? `${startupCost ?? 0}..${totalCost}` : undefined,
      },
      estimatedRows: planRows,
      actualRows,
      actualTime,
      filter,
      detail,
      level,
      isIndex,
      isSeqScan: isSeq,
    });

    if (Array.isArray(obj['Plans'])) {
      for (const child of obj['Plans']) {
        if (child && typeof child === 'object') {
          traverse(child as Record<string, unknown>, level + 1, nodeId);
        }
      }
    }
  }

  traverse(planObj, 0, null);

  const planningTime = rootObj?.['Planning Time'] ? `${rootObj['Planning Time']} ms` : undefined;
  const executionTime = rootObj?.['Execution Time'] ? `${rootObj['Execution Time']} ms` : undefined;

  return {
    nodes,
    totalCost: planObj['Total Cost'] !== undefined ? String(planObj['Total Cost']) : undefined,
    estimatedRows: typeof planObj['Plan Rows'] === 'number' ? planObj['Plan Rows'] : undefined,
    actualRows: typeof planObj['Actual Rows'] === 'number' ? planObj['Actual Rows'] : undefined,
    planningTime,
    executionTime,
    hasIndexScan,
    hasSeqScan,
  };
}

function parseDuckdbJsonPlan(rootObj: Record<string, unknown>): ParsedPlan {
  const nodes: PlanNode[] = [];
  let hasIndexScan = false;
  let hasSeqScan = false;

  function traverse(obj: Record<string, unknown>, level: number, parentId: string | null) {
    const nodeId = `duck_node_${nodes.length + 1}`;
    const nodeType = String(obj?.name || obj?.operator_type || 'Operation').trim();
    const timing = obj?.timing !== undefined ? `${Number(obj.timing).toFixed(3)} ms` : undefined;
    const cardinality = typeof obj?.cardinality === 'number' ? obj.cardinality : undefined;
    const extraInfo = obj?.extra_info ? String(obj.extra_info).replace(/\s+/g, ' ').trim() : '';
    const detail = extraInfo ? `${nodeType}: ${extraInfo}` : nodeType;

    const lower = nodeType.toLowerCase();
    const isIndex = lower.includes('index') || lower.includes('art_scan');
    const isSeq = lower.includes('seq_scan') || lower.includes('table_scan') || (lower.includes('scan') && !isIndex);
    if (isIndex) hasIndexScan = true;
    if (isSeq) hasSeqScan = true;

    nodes.push({
      id: nodeId,
      parentId,
      nodeType,
      actualRows: cardinality,
      actualTime: timing,
      detail,
      level,
      isIndex,
      isSeqScan: isSeq,
    });

    if (Array.isArray(obj?.children)) {
      for (const child of obj.children) {
        if (child && typeof child === 'object') {
          traverse(child as Record<string, unknown>, level + 1, nodeId);
        }
      }
    }
  }

  traverse(rootObj, 0, null);
  const execTime = rootObj?.timing !== undefined ? `${Number(rootObj.timing).toFixed(3)} ms` : undefined;

  return {
    nodes,
    executionTime: execTime,
    hasIndexScan,
    hasSeqScan,
  };
}

function parseTextPlan(planLines: string[]): ParsedPlan {
  const nodes: PlanNode[] = [];
  let hasIndexScan = false;
  let hasSeqScan = false;
  let totalCost: string | undefined;
  let estimatedRows: number | undefined;
  let actualRows: number | undefined;
  let planningTime: string | undefined;
  let executionTime: string | undefined;

  // Regex patterns
  const costRegex = /cost=([\d.]+)\.\.([\d.]+)\s+rows=(\d+)/i;
  const actualRegex = /actual\s+(?:time=[\d.]+\.\.[\d.]+\s+)?rows=(\d+)/i;

  for (let i = 0; i < planLines.length; i++) {
    const rawLine = planLines[i];
    const trimmed = rawLine.trim();

    if (trimmed.toLowerCase().startsWith('planning time:')) {
      planningTime = trimmed.split(':')[1]?.trim();
      continue;
    }
    if (trimmed.toLowerCase().startsWith('execution time:')) {
      executionTime = trimmed.split(':')[1]?.trim();
      continue;
    }

    if (trimmed.length === 0) continue;

    // Detect indent level
    const leadingSpaces = rawLine.length - rawLine.trimStart().length;
    const hasArrow = trimmed.startsWith('->');
    const indentLevel = Math.min(Math.floor(leadingSpaces / 2), 6);

    // Extract Cost and Rows
    const costMatch = rawLine.match(costRegex);
    let nodeCost: PlanNode['cost'] | undefined;
    let nodeEstRows: number | undefined;
    let nodeActualRows: number | undefined;

    if (costMatch) {
      const startup = parseFloat(costMatch[1]);
      const total = parseFloat(costMatch[2]);
      const rows = parseInt(costMatch[3], 10);
      nodeCost = {
        startup,
        total,
        raw: `${costMatch[1]}..${costMatch[2]}`,
      };
      nodeEstRows = rows;

      // First node with cost sets top-level totalCost and estimatedRows
      if (!totalCost) {
        totalCost = costMatch[2];
      }
      if (estimatedRows === undefined) {
        estimatedRows = rows;
      }
    }

    const actualMatch = rawLine.match(actualRegex);
    if (actualMatch) {
      nodeActualRows = parseInt(actualMatch[1], 10);
      if (actualRows === undefined) {
        actualRows = nodeActualRows;
      }
    }

    // Node Type & Details
    let cleanDetail = trimmed;
    if (cleanDetail.startsWith('->')) {
      cleanDetail = cleanDetail.substring(2).trim();
    }

    const isIndex =
      cleanDetail.toLowerCase().includes('index') ||
      cleanDetail.toLowerCase().includes('search');
    const isSeq =
      cleanDetail.toLowerCase().includes('seq scan') ||
      (cleanDetail.toLowerCase().includes('scan') && !isIndex);

    if (isIndex) hasIndexScan = true;
    if (isSeq) hasSeqScan = true;

    nodes.push({
      id: `text_node_${i}`,
      nodeType: cleanDetail.split('(')[0]?.trim() || cleanDetail,
      detail: cleanDetail,
      level: hasArrow ? Math.max(1, indentLevel) : indentLevel,
      cost: nodeCost,
      estimatedRows: nodeEstRows,
      actualRows: nodeActualRows,
      isIndex,
      isSeqScan: isSeq,
    });
  }

  return {
    nodes,
    totalCost,
    estimatedRows,
    actualRows,
    planningTime,
    executionTime,
    hasIndexScan,
    hasSeqScan,
  };
}
