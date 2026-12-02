/**
 * The values a new database row starts with — one rule for every path that creates rows:
 * a row added in the app (`createPage`, the view's optimistic row), a CSV import
 * (`bulkCreatePages`) and a row an agent creates over MCP (`create_page`,
 * `bulk_create_pages`). Before this lived in one place, MCP rows skipped it and landed in
 * no board column at all.
 *
 * A default is one option of a select or status column (`column.defaultValue`). The stock
 * `status` column without a chosen default starts rows at its first "to do" option. A value
 * the creator gives — including an explicit `null` — always wins over a default.
 *
 * Pure and client-safe: no server imports.
 */

type OptionLike = string | { value: string; group?: string };

type ColumnLike = {
  id: string;
  name?: string;
  type: string;
  options?: unknown;
  defaultValue?: unknown;
};

/**
 * A new row's value for the stock `status` column (the blank database, the templates):
 * its first option in the "to do" group, in whatever language the database was made
 * ("To Do", "Yapılacak", "Backlog"). Stock columns from before the options carried a
 * group are plain strings — there the old "To Do" still applies.
 */
export function stockStatusDefault(options: readonly OptionLike[] | undefined): string | undefined {
  const entries = (options ?? []).map((o) => (typeof o === 'string' ? { value: o, group: undefined } : o));
  return entries.find((o) => o.group === 'todo')?.value ?? entries.find((o) => o.value === 'To Do')?.value;
}

/** Only a column that holds one option takes a default. */
export function columnTakesDefault(type: string): boolean {
  return type === 'select' || type === 'status';
}

function optionValues(options: unknown): string[] {
  if (!Array.isArray(options)) return [];
  return options
    .map((o) => (typeof o === 'string' ? o : o && typeof o === 'object' ? (o as { value?: unknown }).value : undefined))
    .filter((v): v is string => typeof v === 'string');
}

/** What a new row gets in this column when its creator gives nothing, if anything. */
export function columnDefault(col: ColumnLike): string | undefined {
  if (!columnTakesDefault(col.type)) return undefined;
  if (typeof col.defaultValue === 'string' && col.defaultValue) return col.defaultValue;
  if (col.id === 'status') return stockStatusDefault(Array.isArray(col.options) ? (col.options as OptionLike[]) : undefined);
  return undefined;
}

/** Column id → starting value, for every column that has one. */
export function rowDefaults(schema: readonly ColumnLike[] | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const col of schema ?? []) {
    const value = columnDefault(col);
    if (value !== undefined) out[col.id] = value;
  }
  return out;
}

/**
 * The schema as an agent should read it: every column's effective default in
 * `defaultValue`, including the stock Status column's implicit one, so "what will a row I
 * create get?" is answered by the schema itself. For reading only — never write it back.
 */
export function schemaWithEffectiveDefaults<T extends ColumnLike>(schema: readonly T[] | null | undefined): T[] {
  return (schema ?? []).map((col) => {
    const value = columnDefault(col);
    return value !== undefined && col.defaultValue !== value ? { ...col, defaultValue: value } : col;
  });
}

/** Why `defaultValue` cannot go on this column, or null when it can (or none is set). */
export function columnDefaultError(col: ColumnLike): string | null {
  if (col.defaultValue === undefined || col.defaultValue === null) return null;
  const name = col.name ?? col.id;
  if (!columnTakesDefault(col.type)) {
    return `Column "${name}" is ${col.type}: only select and status columns take a default.`;
  }
  const values = optionValues(col.options);
  if (typeof col.defaultValue !== 'string' || !values.includes(col.defaultValue)) {
    return `Default "${String(col.defaultValue)}" is not an option of column "${name}". Options: ${values.length ? values.join(', ') : '(none)'}.`;
  }
  return null;
}
