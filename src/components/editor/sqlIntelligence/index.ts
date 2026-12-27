import { sql } from '@codemirror/lang-sql';
import type { Extension } from '@codemirror/state';
import type { QueryHistoryItem, SqlSnippet } from '../../../types/queryHistory';
import { createGoToTableExtension } from './actions';
import { createActiveStatementHighlight } from './activeStatement';
import { buildRichSchemaCatalog, type BuildSchemaParams } from './catalog';
import { createSmartSqlCompletion } from './completion';
import { createSqlDiagnosticsExtension } from './diagnostics';
import { resolveSqlDialect } from './dialect';
import { buildTableUsageScores } from './historyRanking';
import { createSqlHoverTooltip } from './hover';
import { createSignatureHelpExtension } from './signatureHelp';

export * from './dialect';
export * from './catalog';
export * from './analyzer';
export * from './completion';
export * from './hover';
export * from './historyRanking';
export * from './templates';
export * from './activeStatement';
export * from './diagnostics';
export * from './signatureHelp';
export * from './actions';

export interface CreateSqlEditorExtensionsParams extends BuildSchemaParams {
  driver?: string;
  defaultSchema?: string;
  snippets?: readonly SqlSnippet[];
  queryHistory?: readonly QueryHistoryItem[];
  onOpenTable?: (target: { table: string; schema?: string }) => void;
}

/**
 * Single seam for SqlEditor: returns CodeMirror SQL language, schema-aware smart completion,
 * schema hover tooltip, active statement highlight, live diagnostics, signature help, and Cmd+Click navigation.
 */
export function createSqlEditorExtensions(
  params: CreateSqlEditorExtensionsParams
): Extension[] {
  const { driver, defaultSchema, snippets, queryHistory, onOpenTable, ...schemaParams } = params;
  const dialect = resolveSqlDialect(driver);
  const catalog = buildRichSchemaCatalog(schemaParams);
  const tableUsageScores = buildTableUsageScores(queryHistory, schemaParams.connectionId);

  return [
    sql({
      dialect,
      schema: catalog.cmSchema,
      defaultSchema,
      upperCaseKeywords: true,
    }),
    dialect.language.data.of({
      autocomplete: createSmartSqlCompletion(catalog, {
        driver,
        defaultSchema,
        snippets,
        connectionId: schemaParams.connectionId,
        tableUsageScores,
      }),
    }),
    createSqlHoverTooltip(catalog, { driver, defaultSchema }),
    createActiveStatementHighlight(driver),
    createSqlDiagnosticsExtension(catalog, { driver, defaultSchema }),
    createSignatureHelpExtension(driver),
    createGoToTableExtension(catalog, { driver, defaultSchema }, onOpenTable),
  ];
}
