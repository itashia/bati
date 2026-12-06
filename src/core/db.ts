import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { configuredOutput, loadConfig } from './config.js';
import { listFiles, writeOutput } from './files.js';
import type { ClassInfo, ProjectModel, TaskResult } from './types.js';

export interface Column {
  name: string;
  type: string;
  nullable: boolean;
  primary: boolean;
  unique: boolean;
  default?: string;
}

export interface ForeignKey {
  columns: string[];
  table: string;
  references: string[];
}

export interface Table {
  name: string;
  file: string;
  source: 'laravel' | 'prisma' | 'drizzle' | 'sql';
  columns: Column[];
  foreignKeys: ForeignKey[];
}

const identifier = (value: string) => value.trim().replace(/^[`"\[]|[`"\]]$/g, '');
const split = (source: string, separator = ',') => {
  const values: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < source.length; i++) {
    const character = source[i];
    if (quote) {
      if (character === quote && source[i + 1] === quote) i++;
      else if (character === quote) quote = '';
      else if (character === '\\') i++;
    } else if (["'", '"', '`'].includes(character)) quote = character;
    else if (character === '(') depth++;
    else if (character === ')') depth--;
    else if (character === separator && depth === 0) {
      values.push(source.slice(start, i).trim());
      start = i + 1;
    }
  }
  values.push(source.slice(start).trim());
  return values.filter(Boolean);
};

const newColumn = (name: string, type: string, properties: Partial<Column> = {}): Column =>
  ({ name, type, nullable: false, primary: false, unique: false, ...properties });
const columnNames = (value: string) => split(value).map(identifier);
const sqlId = '(?:"(?:""|[^"])+"|`[^`]+`|\\[[^\\]]+\\]|[\\w$.-]+)';

function parseSql(source: string, file: string, tables: Map<string, Table>) {
  const key = new RegExp(`^FOREIGN\\s+KEY\\s*\\(([^)]+)\\)\\s*REFERENCES\\s+(${sqlId})\\s*\\(([^)]+)\\)`, 'i');
  const definition = new RegExp(`^(${sqlId})\\s+(.+)`, 'is');
  const apply = (table: Table, raw: string) => {
    const line = raw.replace(new RegExp(`^CONSTRAINT\\s+${sqlId}\\s+`, 'i'), '');
    const fk = line.match(key);
    if (fk) {
      table.foreignKeys.push({ columns: columnNames(fk[1]), table: identifier(fk[2]), references: columnNames(fk[3]) });
      return;
    }
    const index = line.match(/^(PRIMARY KEY|UNIQUE)\s*\(([^)]+)\)/i);
    if (index) {
      for (const column of table.columns.filter((column) => columnNames(index[2]).includes(column.name))) {
        if (index[1].toUpperCase() === 'PRIMARY KEY') { column.primary = true; column.nullable = false; }
        else if (columnNames(index[2]).length === 1) column.unique = true;
      }
      return;
    }
    if (/^(CHECK|KEY|INDEX|FOREIGN)\b/i.test(line)) return;
    const match = line.match(definition);
    if (!match) return;
    const [, name, rest] = match;
    const field = identifier(name);
    const type = rest.split(/\s+(?=(?:NOT NULL|NULL|DEFAULT|PRIMARY KEY|UNIQUE|REFERENCES|CHECK|GENERATED|COLLATE|CONSTRAINT)\b)/i)[0].trim();
    const primary = /\bPRIMARY\s+KEY\b/i.test(rest);
    const value = rest.match(/\bDEFAULT\s+(.+?)(?=\s+(?:NOT NULL|UNIQUE|PRIMARY KEY|REFERENCES|CHECK)\b|$)/is)?.[1];
    table.columns = table.columns.filter((column) => column.name !== field);
    table.columns.push(newColumn(field, type, { primary, nullable: !primary && !/\bNOT NULL\b/i.test(rest), unique: /\bUNIQUE\b/i.test(rest), default: value }));
    const reference = rest.match(new RegExp(`\\bREFERENCES\\s+(${sqlId})\\s*\\(([^)]+)\\)`, 'i'));
    if (reference) table.foreignKeys.push({ columns: [field], table: identifier(reference[1]), references: columnNames(reference[2]) });
  };
  const withoutComments = source.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|`[^`]*`|--[^\r\n]*|\/\*[\s\S]*?\*\//g, (value) => /^--|^\/\*/.test(value) ? ' ' : value);
  for (const statement of split(withoutComments, ';')) {
    const create = statement.match(new RegExp(`^CREATE\\s+(?:TEMP(?:ORARY)?\\s+)?TABLE\\s+(?:IF NOT EXISTS\\s+)?(${sqlId})\\s*\\(([\\s\\S]*)\\)\\s*[^()]*$`, 'i'));
    if (create) {
      const table: Table = { name: identifier(create[1]), file, source: 'sql', columns: [], foreignKeys: [] };
      const definitions = split(create[2]);
      for (const line of [...definitions.filter((line) => !/^(?:CONSTRAINT|PRIMARY KEY|UNIQUE|FOREIGN KEY)\b/i.test(line)), ...definitions.filter((line) => /^(?:CONSTRAINT|PRIMARY KEY|UNIQUE|FOREIGN KEY)\b/i.test(line))]) apply(table, line);
      tables.set(table.name, table);
      continue;
    }
    const alter = statement.match(new RegExp(`^ALTER\\s+TABLE\\s+(?:ONLY\\s+)?(${sqlId})\\s+([\\s\\S]+)$`, 'i'));
    if (alter) {
      const table = tables.get(identifier(alter[1]));
      if (!table) continue;
      for (const action of split(alter[2])) {
        const added = action.match(/^ADD\s+(?:COLUMN\s+)?(?:IF NOT EXISTS\s+)?([\s\S]+)/i);
        if (added) apply(table, added[1]);
        const dropped = action.match(new RegExp(`^DROP\\s+COLUMN\\s+(?:IF EXISTS\\s+)?(${sqlId})`, 'i'));
        if (dropped) table.columns = table.columns.filter((column) => column.name !== identifier(dropped[1]));
        const renamed = action.match(new RegExp(`^RENAME\\s+COLUMN\\s+(${sqlId})\\s+TO\\s+(${sqlId})`, 'i'));
        if (renamed) {
          const column = table.columns.find((item) => item.name === identifier(renamed[1]));
          if (column) column.name = identifier(renamed[2]);
        }
      }
    }
    const dropped = statement.match(new RegExp(`^DROP\\s+TABLE\\s+(?:IF EXISTS\\s+)?(${sqlId})`, 'i'));
    if (dropped) tables.delete(identifier(dropped[1]));
  }
}

function parsePrisma(source: string, file: string, tables: Map<string, Table>) {
  const blocks = [...source.matchAll(/^\s*(model|enum)\s+(\w+)\s*\{([\s\S]*?)^\s*\}/gm)];
  const models = new Map(blocks.filter((match) => match[1] === 'model').map((match) => [match[2], {
    name: match[3].match(/@@map\(\s*"([^"]+)"\s*\)/)?.[1] ?? match[2],
    fields: match[3].split('\n').map((line) => line.replace(/\/\/.*$/, '').trim().match(/^(\w+)\s+(\w+)(\[\]|\?)?\s*(.*)$/)).filter((line): line is RegExpMatchArray => !!line)
  }]));
  const fieldMapping = (attribute: string) => attribute.match(/(?<!@)@map\(\s*"([^"]+)"\s*\)/)?.[1];
  for (const model of models.values()) {
    const table: Table = { name: model.name, file, source: 'prisma', columns: [], foreignKeys: [] };
    const fieldName = (fields: RegExpMatchArray[], name: string) => fieldMapping(fields.find((field) => field[1] === name)?.[4] ?? '') ?? name;
    for (const [, name, type, modifier, attributes] of model.fields) {
      const target = models.get(type);
      if (target) {
        const relation = attributes.match(/fields\s*:\s*\[([^\]]+)\][\s\S]*?references\s*:\s*\[([^\]]+)\]/);
        if (relation) table.foreignKeys.push({
          columns: columnNames(relation[1]).map((field) => fieldName(model.fields, field)),
          table: target.name,
          references: columnNames(relation[2]).map((field) => fieldName(target.fields, field))
        });
      } else {
        const enumeration = blocks.some((match) => match[1] === 'enum' && match[2] === type);
        table.columns.push(newColumn(fieldMapping(attributes) ?? name, (enumeration ? 'enum' : type) + (modifier === '[]' ? '[]' : ''), {
          nullable: modifier === '?', primary: /@id\b/.test(attributes), unique: /@unique\b/.test(attributes),
          default: attributes.match(/@default\((.+)\)(?=\s+@|$)/)?.[1]
        }));
      }
    }
    const block = blocks.find((item) => item[1] === 'model' && models.get(item[2]) === model)?.[3];
    for (const match of block?.matchAll(/@@id\(\s*\[([^\]]+)\]/g) ?? []) {
      const names = columnNames(match[1]).map((field) => fieldName(model.fields, field));
      for (const column of table.columns) if (names.includes(column.name)) column.primary = true;
    }
    tables.set(table.name, table);
  }
}

async function parseLaravel(source: string, file: string, tables: Map<string, Table>) {
  const { parsePhpSource, walkPhp, phpName, phpString } = await import('./php.js');
  type Node = import('./php.js').PhpNode;
  const chain = (node: Node) => {
    const calls: { method: string; args: Node[] }[] = [];
    let cursor = node;
    while (cursor?.kind === 'call' && ['propertylookup', 'staticlookup'].includes(cursor.what?.kind)) {
      calls.unshift({ method: phpName(cursor.what.offset), args: cursor.arguments });
      cursor = cursor.what.what;
    }
    return { calls, cursor };
  };
  const ignored = new Set(['index', 'fullText', 'spatialIndex', 'dropIndex', 'dropForeign', 'comment', 'engine', 'charset', 'collation']);
  const arg = (node: Node | undefined) => phpString(node) ?? (node?.kind === 'array' ? node.items.map((item: Node) => phpString(item.value)).filter(Boolean) : undefined);
  for (const method of [...walkPhp(parsePhpSource(source, file))].filter((node) => node.kind === 'method' && phpName(node.name) === 'up')) {
    for (const node of walkPhp(method.body)) {
      if (node.kind !== 'call' || node.what?.kind !== 'staticlookup' || phpName(node.what.what).split('\\').at(-1) !== 'Schema') continue;
      const name = phpString(node.arguments[0]);
      const action = phpName(node.what.offset);
      if (!name) continue;
      if (['drop', 'dropIfExists'].includes(action)) { tables.delete(name); continue; }
      if (action === 'rename') {
        const target = phpString(node.arguments[1]);
        const existing = tables.get(name);
        if (target && existing) {
          tables.delete(name);
          existing.name = target;
          tables.set(target, existing);
          for (const table of tables.values()) for (const key of table.foreignKeys) if (key.table === name) key.table = target;
        }
        continue;
      }
      if (!['create', 'table'].includes(action)) continue;
      const table: Table = tables.get(name) ?? { name, file, source: 'laravel', columns: [], foreignKeys: [] };
      tables.set(name, table);
      const callback = node.arguments[1];
      const receiver = phpName(callback?.arguments?.[0]?.name);
      for (const statement of walkPhp(callback?.body)) {
        if (statement.kind !== 'expressionstatement') continue;
        const { calls, cursor } = chain(statement.expression);
        if (cursor?.kind !== 'variable' || phpName(cursor) !== receiver || !calls.length) continue;
        const [{ method, args }, ...modifiers] = calls;
        const named = phpString(args[0]);
        const find = (name: string) => modifiers.find((call) => call.method === name);
        const add = (column: Column) => {
          table.columns = table.columns.filter((entry) => entry.name !== column.name);
          table.columns.push(column);
        };
        if (ignored.has(method)) continue;
        if (['dropColumn', 'renameColumn'].includes(method)) {
          const names = [arg(args[0])].flat().filter(Boolean);
          if (method === 'dropColumn') table.columns = table.columns.filter((column) => !names.includes(column.name));
          else {
            const column = table.columns.find((column) => column.name === named);
            const target = phpString(args[1]);
            if (column && target) column.name = target;
          }
          continue;
        }
        if (['timestamps', 'timestampsTz', 'nullableTimestamps', 'softDeletes', 'softDeletesTz', 'rememberToken'].includes(method)) {
          const columns = method.toLowerCase().includes('timestamps') ? ['created_at', 'updated_at'] : [named ?? (method === 'rememberToken' ? 'remember_token' : 'deleted_at')];
          for (const column of columns) add(newColumn(column, method === 'rememberToken' ? 'string' : 'timestamp', { nullable: true }));
          continue;
        }
        if (method === 'primary' || method === 'unique') {
          const names = [arg(args[0])].flat();
          for (const column of table.columns.filter((column) => names.includes(column.name))) {
            if (method === 'primary') column.primary = true;
            else if (names.length === 1) column.unique = true;
          }
          continue;
        }
        if (method !== 'foreign') {
          if (!named && method !== 'id' && !/increments$/i.test(method)) continue;
          const primary = method === 'id' || /increments$/i.test(method) || !!find('primary');
          const type = primary && (method === 'id' || /increments$/i.test(method)) || ['foreignId', 'foreignIdFor'].includes(method) ? 'bigint' :
            method === 'foreignUuid' ? 'uuid' : method === 'foreignUlid' ? 'ulid' : method;
          const value = find('default')?.args[0];
          add(newColumn(named ?? 'id', type, { primary, nullable: !!find('nullable') && find('nullable')?.args[0]?.value !== false,
            unique: !!find('unique'), default: value?.loc?.source ?? value?.raw ?? (value ? String(value.value) : undefined) }));
        }
        const constrained = find('constrained');
        const on = phpString(find('on')?.args[0]);
        const refers = arg(find('references')?.args[0]);
        const columns = [arg(args[0])].flat().filter((value): value is string => !!value);
        const target = on ?? (constrained && named ? phpString(constrained.args[0]) ?? named.replace(/_id$/, '').replace(/y$/, 'ie') + 's' : undefined);
        if (target && columns.length) table.foreignKeys.push({ columns, table: target, references: refers ? [refers].flat() : [phpString(constrained?.args[1]) ?? 'id'] });
      }
    }
  }
}

async function parseDrizzle(files: { file: string; source: string }[], tables: Map<string, Table>) {
  const { default: ts } = await import('typescript');
  const keys = new Map<string, { table: Table; columns: Map<string, string> }>();
  const deferred: { from: Table; column: string; variable: string; key: string }[] = [];
  for (const { file, source } of files) {
    if (!/\b(?:pgTable|mysqlTable|sqliteTable|singlestoreTable)\b/.test(source)) continue;
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const text = (node: import('typescript').Node) => node.getText(ast);
    const literal = (node?: import('typescript').Node) => node && ts.isStringLiteralLike(node) ? node.text : undefined;
    const visit = (node: import('typescript').Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer) && /^(?:\w+\.)?(?:pgTable|mysqlTable|sqliteTable|singlestoreTable)$/.test(text(node.initializer.expression))) {
        const [name, rawColumns] = node.initializer.arguments;
        const tableName = literal(name);
        if (tableName && rawColumns && ts.isObjectLiteralExpression(rawColumns)) {
          const table: Table = { name: tableName, file, source: 'drizzle', columns: [], foreignKeys: [] };
          const names = new Map<string, string>();
          keys.set(node.name.text, { table, columns: names });
          tables.set(tableName, table);
          for (const field of rawColumns.properties) {
            if (!ts.isPropertyAssignment(field)) continue;
            const key = literal(field.name) ?? text(field.name);
            let expression = field.initializer;
            const methods = new Map<string, readonly import('typescript').Expression[]>();
            while (ts.isCallExpression(expression) && ts.isPropertyAccessExpression(expression.expression) && ts.isCallExpression(expression.expression.expression)) {
              methods.set(expression.expression.name.text, expression.arguments);
              expression = expression.expression.expression;
            }
            if (!ts.isCallExpression(expression)) continue;
            const name = literal(expression.arguments[0]) ?? key;
            const type = text(expression.expression).split('.').at(-1)!;
            const primary = methods.has('primaryKey');
            const value = methods.get('default')?.[0];
            table.columns.push(newColumn(name, type + (methods.has('array') ? '[]' : ''), { primary,
              nullable: !primary && !methods.has('notNull'), unique: methods.has('unique'), default: value ? text(value) : undefined }));
            names.set(key, name);
            const reference = methods.get('references')?.[0];
            if (reference && ts.isArrowFunction(reference) && ts.isPropertyAccessExpression(reference.body) && ts.isIdentifier(reference.body.expression)) {
              deferred.push({ from: table, column: name, variable: reference.body.expression.text, key: reference.body.name.text });
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(ast);
  }
  for (const item of deferred) {
    const to = keys.get(item.variable);
    const field = to?.columns.get(item.key);
    if (to && field) item.from.foreignKeys.push({ columns: [item.column], table: to.table.name, references: [field] });
  }
}

export async function collectSchema(dir: string) {
  const root = path.resolve(dir);
  const files = await listFiles(root, ['**/*.prisma', '**/*.sql', '**/migrations/**/*.php', '**/*.{ts,js,mts,cts,mjs,cjs}']);
  const tables = new Map<string, Table>();
  const drizzle: { file: string; source: string }[] = [];
  for (const file of files) {
    const source = await readFile(path.join(root, file), 'utf8');
    if (file.endsWith('.sql')) parseSql(source, file, tables);
    else if (file.endsWith('.prisma')) parsePrisma(source, file, tables);
    else if (file.endsWith('.php')) await parseLaravel(source, file, tables);
    else drizzle.push({ file, source });
  }
  if (drizzle.length) await parseDrizzle(drizzle, tables);
  return { root, tables: [...tables.values()].sort((a, b) => a.name.localeCompare(b.name)) };
}

const tsType = (type: string): string => {
  if (type.endsWith('[]')) return `Array<${tsType(type.slice(0, -2))}>`;
  if (/^(?:bit|bool)/i.test(type)) return 'boolean';
  if (/^(?:unsigned)?(?:tiny|small|medium|big)?int|^(?:numeric|serial|decimal|number|double|float|real|money)/i.test(type)) return 'number';
  if (/^(?:bytea|blob|binary|bytes)/i.test(type)) return 'Uint8Array';
  if (/^(?:json|array|object|unsupported)/i.test(type)) return 'unknown';
  return 'string';
};

export function schemaText(tables: Table[], format: string): string {
  if (format === 'json') return JSON.stringify(tables, null, 2);
  if (format === 'types') return `export interface Database {\n${tables.map((table) => `  ${JSON.stringify(table.name)}: {\n${table.columns.map((column) =>
    `    ${JSON.stringify(column.name)}: ${tsType(column.type)}${column.nullable ? ' | null' : ''};`).join('\n')}\n  };\n`).join('')}}\n`;
  if (format === 'eloquent') {
    const phpType = (type: string) => ({ number: 'int|float', string: 'string', boolean: 'bool', unknown: 'mixed', Uint8Array: 'string' })[tsType(type)] ?? 'array';
    return tables.map((table) => [`### ${JSON.stringify(table.name)}`, '', '```php', '/**', ...table.columns.map((column) =>
      ` * @property ${phpType(column.type)}${column.nullable ? '|null' : ''} $${column.name.replace(/[^\w]/g, '_')}`), ' */', '```'].join('\n')).join('\n\n');
  }
  const ids = new Map(tables.map((table, index) => [table.name, 'T' + index]));
  const label = (name: string) => name.replace(/[^\w]/g, '_') || '_';
  return ['erDiagram', ...tables.flatMap((table) => [
    `  ${ids.get(table.name)}["${table.name.replace(/["\r\n]/g, '')}"] {`,
    ...table.columns.map((column) => `    ${label(column.type)} ${label(column.name)}${column.primary ? ' PK' : table.foreignKeys.some((key) => key.columns.includes(column.name)) ? ' FK' : column.unique ? ' UK' : ''}`),
    '  }',
    ...table.foreignKeys.filter((key) => ids.has(key.table)).map((key) => `  ${ids.get(key.table)} ||--o{ ${ids.get(table.name)} : "${label(key.columns.join('_'))}"`)
  ])].join('\n');
}

export async function db(options: { dir: string; format?: string; out?: string }): Promise<TaskResult> {
  const schema = await collectSchema(options.dir);
  const format = options.format ?? 'svg';
  const suffix: Record<string, string> = { svg: 'svg', png: 'png', mermaid: 'mmd', json: 'json', types: 'ts', eloquent: 'md' };
  if (!Object.hasOwn(suffix, format)) throw new Error('Database format must be svg, png, mermaid, json, types, or eloquent');
  const relations = schema.tables.reduce((total, table) => total + table.foreignKeys.length, 0);
  let content: Buffer | string;
  if (format === 'svg' || format === 'png') {
    const { renderSvg, toPng } = await import('./diagram.js');
    const names = new Set(schema.tables.map((table) => table.name));
    const model: ProjectModel = { root: schema.root, files: [], classes: schema.tables.map((table): ClassInfo => ({
      id: table.name, name: table.name, kind: 'class', file: table.file, lang: table.source === 'laravel' ? 'php' : 'ts',
      props: table.columns.map((column) => ({ name: column.name, visibility: 'public', static: false,
        type: [column.type, column.primary ? 'PK' : '', column.nullable ? 'NULL' : ''].filter(Boolean).join(' · ') })),
      methods: [], traits: [], implements: []
    })), edges: schema.tables.flatMap((table) => table.foreignKeys.filter((key) => names.has(key.table)).map((key) => ({ from: table.name, to: key.table, kind: 'uses' }))) };
    const svg = renderSvg(model, schema.tables.length, 'TABLE', 'tables');
    content = format === 'png' ? toPng(svg, 1) : svg;
  } else content = schemaText(schema.tables, format) + '\n';
  const target = configuredOutput(schema.root, await loadConfig(schema.root), 'db', `bati-db.${suffix[format]}`, options.out);
  const output = await writeOutput(target, content);
  return { title: 'Database schema', output, lines: [`${schema.tables.length} tables · ${relations} relations`, output], data: schema };
}
