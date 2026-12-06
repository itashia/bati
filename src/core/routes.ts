import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { configuredOutput, loadConfig } from './config.js';
import { codePattern } from './deps.js';
import { listFiles, writeOutput } from './files.js';
import type { TaskResult } from './types.js';

export const httpMethods = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace'];
type Shape = { type?: string | string[]; properties?: Record<string, Shape>; required?: string[]; items?: Shape; format?: string };
export interface Route {
  method: string;
  path: string;
  framework: string;
  file: string;
  line: number;
  middleware: string[];
  controller?: string;
  controllerFile?: string;
  controllerLine?: number;
  request?: Shape;
  response?: Shape;
}

const normalize = (...parts: string[]) => ('/' + parts.join('/')).replace(/\/{2,}/g, '/').replace(/\/$/, '') || '/';
const routePath = (value: string) => value.replace(/:([a-zA-Z_]\w*)\??/g, '{$1}').replace(/\{([^}]+)\?\}/g, '{$1}');
const staticRoutes = (verb: string) => verb === 'all' || verb === 'any' ? httpMethods : httpMethods.includes(verb) ? [verb] : [];

async function laravelRoutes(root: string, files: string[]) {
  const php = await import('./php.js');
  type Node = import('./php.js').PhpNode;
  const resolve = await php.phpResolver(root, new Set(files));
  const result: Route[] = [];
  const sources = new Map<string, { ast: Node; imports: Map<string, string>; namespace: string }>();
  const load = async (file: string) => {
    const cached = sources.get(file);
    if (cached) return cached;
    const ast = php.parsePhpSource(await readFile(path.join(root, file), 'utf8'), file);
    const imports = new Map<string, string>();
    let namespace = '';
    for (const node of php.walkPhp(ast)) {
      if (node.kind === 'namespace') namespace = node.name;
      if (node.kind === 'usegroup') for (const item of node.items) {
        const name = [node.name, item.name].filter(Boolean).join('\\');
        imports.set(php.phpName(item.alias) || name.split('\\').at(-1)!, name);
      }
    }
    const value = { ast, imports, namespace };
    sources.set(file, value);
    return value;
  };
  const lookup = (name: string, data: Awaited<ReturnType<typeof load>>) => {
    const qualified = name.replace(/^\\/, '');
    if (name.startsWith('\\')) return resolve(qualified);
    const [head, ...tail] = qualified.split('\\');
    const imported = data.imports.get(head);
    return resolve(imported ? [imported, ...tail].join('\\') : [data.namespace, qualified].filter(Boolean).join('\\')) ?? resolve(qualified);
  };
  const entries = (node: Node | undefined): Node[] => node?.kind === 'array' ? node.items : [];
  const list = (node: Node | undefined): string[] => (node?.kind === 'array' ? entries(node).map((entry) => entry.value) : [node]).flatMap((item) => {
    const value = php.phpString(item) ?? (item?.kind === 'staticlookup' ? php.phpName(item.what) : '');
    return value ? [value] : [];
  });
  const extract = async (name: string, data: Awaited<ReturnType<typeof load>>, method: string, request: boolean): Promise<Shape | undefined> => {
    const file = lookup(name, data);
    if (!file) return;
    const target = await load(file);
    const methodNode = [...php.walkPhp(target.ast)].find((node) => node.kind === 'method' && php.phpName(node.name) === method);
    const returned = [...php.walkPhp(methodNode?.body)].find((node) => node.kind === 'return' && node.expr?.kind === 'array');
    if (!returned) return;
    const fields: Record<string, Shape> = Object.create(null);
    const required: string[] = [];
    for (const item of entries(returned.expr)) {
      const field = php.phpString(item.key);
      if (!field) continue;
      const rules = list(item.value).flatMap((rule) => rule.split('|'));
      const valueType = request
        ? rules.find((rule) => ['integer', 'numeric', 'boolean', 'array', 'string', 'email', 'date', 'uuid'].includes(rule))
        : ({ string: 'string', number: 'numeric', boolean: 'boolean', array: 'array' } as Record<string, string>)[item.value.kind];
      const type = valueType === 'numeric' ? 'number' : ['email', 'uuid', 'date'].includes(valueType ?? '') ? 'string' : valueType;
      fields[field] = { ...(type ? { type: request && rules.includes('nullable') ? [type, 'null'] : type } : {}),
        ...(['email', 'uuid', 'date'].includes(valueType ?? '') ? { format: valueType } : {}), ...(type === 'array' ? { items: {} } : {}) };
      if (request && rules.includes('required')) required.push(field);
    }
    return { type: 'object', properties: fields, ...(required.length ? { required } : {}) };
  };
  for (const file of files.filter((name) => /^routes\/.*\.php$/.test(name))) {
    const data = await load(file);
    type Scope = { prefix: string; middleware: string[]; controller?: string };
    const register = async (scope: Scope, node: Node, verb: string, uri: string, target?: Node, resourceMethod?: string, resourceClass?: string) => {
      const literal = php.phpString(target);
      const targetParts = entries(target).map((item) => item.value);
      const controllerName = resourceClass || (literal?.includes('@') ? literal.split('@')[0] : undefined) ||
        php.phpName(targetParts[0]?.what) || php.phpName(target?.what) || scope.controller;
      const method = resourceMethod || (literal?.includes('@') ? literal.split('@')[1] : undefined) ||
        php.phpString(targetParts[1]) || (controllerName === scope.controller ? literal : undefined) || '__invoke';
      const route: Route = { framework: 'Laravel', method: verb.toUpperCase(), path: routePath(normalize(scope.prefix, uri)), file,
        line: node.loc?.start.line ?? 1, middleware: [...new Set(scope.middleware)] };
      if (controllerName) {
        route.controller = `${controllerName}::${method}`;
        route.controllerFile = lookup(controllerName, data);
        if (route.controllerFile) {
          const controller = await load(route.controllerFile);
          const action = [...php.walkPhp(controller.ast)].find((member) => member.kind === 'method' && php.phpName(member.name) === method);
          route.controllerLine = action?.loc?.start.line;
          for (const argument of action?.arguments ?? []) {
            const type = php.phpName(argument.type);
            if (type) route.request ??= await extract(type, controller, 'rules', true);
          }
          const names = [php.phpName(action?.type), ...[...php.walkPhp(action?.body)].flatMap((child) =>
            child.kind === 'new' ? [php.phpName(child.what)] : child.kind === 'staticlookup' && php.phpName(child.offset) === 'collection' ? [php.phpName(child.what)] : [])];
          for (const name of names.filter(Boolean)) route.response ??= await extract(name, controller, 'toArray', false);
        }
      }
      result.push(route);
    };
    const walk = async (node: unknown, inherited: Scope): Promise<void> => {
      if (Array.isArray(node)) {
        for (const item of node) await walk(item, inherited);
        return;
      }
      if (!node || typeof node !== 'object') return;
      const value = node as Node;
      if (!value.kind) return;
      const calls: { name: string; args: Node[] }[] = [];
      let cursor = value;
      while (cursor?.kind === 'call' && ['staticlookup', 'propertylookup'].includes(cursor.what?.kind)) {
        calls.unshift({ name: php.phpName(cursor.what.offset).toLowerCase(), args: cursor.arguments });
        cursor = cursor.what.what;
      }
      const facade = php.phpName(cursor);
      if (calls.length && (facade.split('\\').at(-1) === 'Route' || data.imports.get(facade)?.endsWith('\\Route'))) {
        const scope = { ...inherited, middleware: [...inherited.middleware] };
        for (const { name, args } of calls) {
          if (name === 'prefix') scope.prefix = normalize(scope.prefix, php.phpString(args[0]) ?? '');
          if (name === 'middleware') scope.middleware.push(...list(args[0]));
          if (name === 'controller') scope.controller = php.phpName(args[0]?.what) || php.phpString(args[0]);
        }
        const group = calls.find(({ name }) => name === 'group');
        if (group) {
          const callback = group.args.at(-1);
          for (const entry of entries(group.args[0])) {
            if (php.phpString(entry.key) === 'prefix') scope.prefix = normalize(scope.prefix, php.phpString(entry.value) ?? '');
            if (php.phpString(entry.key) === 'middleware') scope.middleware.push(...list(entry.value));
          }
          await walk(callback?.body, scope);
          return;
        }
        const call = calls.find(({ name }) => ['resource', 'apiresource', 'match', 'any', ...httpMethods].includes(name));
        if (!call) return;
        if (['resource', 'apiresource'].includes(call.name)) {
          const rawUri = php.phpString(call.args[0]);
          if (rawUri === undefined) return;
          const singular = rawUri.split('/').at(-1)!.replace(/ies$/, 'y').replace(/(?<!i)s$/, '').replace(/-/g, '_');
          const item = `${rawUri}/{${singular}}`;
          const entries: [string, string, string][] = [['get', rawUri, 'index'], ['post', rawUri, 'store'], ['get', item, 'show'],
            ['put', item, 'update'], ['patch', item, 'update'], ['delete', item, 'destroy']];
          if (call.name === 'resource') entries.push(['get', rawUri + '/create', 'create'], ['get', item + '/edit', 'edit']);
          const only = calls.find(({ name }) => name === 'only');
          const except = calls.find(({ name }) => name === 'except');
          for (const [verb, uri, method] of entries) if ((!only || only.args.flatMap(list).includes(method)) && !except?.args.flatMap(list).includes(method)) {
            await register(scope, value, verb, uri, undefined, method, php.phpName(call.args[1]?.what) || php.phpString(call.args[1]));
          }
          return;
        }
        const match = call.name === 'match';
        const uri = php.phpString(call.args[match ? 1 : 0]);
        if (uri !== undefined) for (const method of match ? list(call.args[0]).flatMap((verb) => staticRoutes(verb.toLowerCase())) : staticRoutes(call.name)) {
          await register(scope, value, method, uri, call.args[match ? 2 : 1]);
        }
        return;
      }
      for (const [key, child] of Object.entries(value)) if (key !== 'loc') await walk(child, inherited);
    };
    const prefix = file === 'routes/api.php' ? '/api' : '';
    await walk(data.ast, { prefix, middleware: [prefix ? 'api' : 'web'] });
  }
  return result;
}

async function javascriptRoutes(root: string, files: string[]) {
  const { default: ts } = await import('typescript');
  const results: Route[] = [];
  const mounts: { parent: string; child: string; prefix: string; middleware: string[] }[] = [];
  const locals: (Route & { router: string })[] = [];
  for (const file of files.filter((name) => !name.endsWith('.php'))) {
    const source = ts.createSourceFile(file, await readFile(path.join(root, file), 'utf8'), ts.ScriptTarget.Latest, true);
    const location = (node: import('typescript').Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const literal = (node: import('typescript').Node | undefined) => node && ts.isStringLiteralLike(node) ? node.text : undefined;
    const next = file.match(/^(?:src\/)?(app|pages)\/(.+)\.[jt]sx?$/);
    if (next) {
      const app = next[1] === 'app';
      const isAppRoute = /(?:^|\/)route$/.test(next[2]);
      const tail = next[2].split('/');
      if ((app && (isAppRoute || tail.at(-1) === 'page')) || (!app && !/^_/.test(tail[0]))) {
        const segments = (app ? tail.slice(0, -1) : tail.filter((part, index) => part !== 'index' || index !== tail.length - 1))
          .filter((part) => !part.startsWith('@') && !/^\([^)]*\)$/.test(part))
          .map((part) => part.replace(/^\[\[?\.{0,3}([^\]]+)\]\]?$/, '{$1}'));
        const url = normalize(...segments);
        const methods = new Set<string>();
        const addMethod = (name?: string) => { if (name && httpMethods.includes(name.toLowerCase())) methods.add(name.toUpperCase()); };
        const visit = (node: import('typescript').Node) => {
          if (isAppRoute) {
            if (ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
              if (ts.isFunctionDeclaration(node)) addMethod(node.name?.text);
              if (ts.isVariableStatement(node)) node.declarationList.declarations.forEach((value) => addMethod(value.name.getText(source)));
            }
            if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) node.exportClause.elements.forEach((element) => addMethod(element.name.text));
          } else if (tail[0] === 'api' && ts.isBinaryExpression(node)) {
            if (/^(?:\w+\.)method$/.test(node.left.getText(source))) addMethod(literal(node.right));
            if (/^(?:\w+\.)method$/.test(node.right.getText(source))) addMethod(literal(node.left));
          } else if (tail[0] === 'api' && ts.isSwitchStatement(node) && /\.method$/.test(node.expression.getText(source))) {
            for (const clause of node.caseBlock.clauses) if (ts.isCaseClause(clause)) addMethod(literal(clause.expression));
          }
          ts.forEachChild(node, visit);
        };
        visit(source);
        if (!isAppRoute && !methods.size) methods.add(!app && tail[0] === 'api' ? 'ANY' : 'GET');
        for (const method of methods) results.push({ method, path: url, framework: app ? 'Next.js App' : 'Next.js Pages', file, line: 1, middleware: [] });
      }
    }
    const routerNames = new Map<string, string>();
    const imports = new Map<string, string>();
    for (const node of source.statements) if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier.text;
      const clause = node.importClause;
      const names = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements.map((element) => element.name.text) : [];
      if (clause?.name) names.push(clause.name.text);
      for (const name of names) imports.set(name, specifier);
    }
    const discover = (node: import('typescript').Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && (ts.isCallExpression(node.initializer) || ts.isNewExpression(node.initializer))) {
        const expression = node.initializer.expression.getText(source);
        const framework = imports.get(expression.split('.')[0]);
        if (framework && ['express', 'fastify', 'hono'].includes(framework)) routerNames.set(node.name.text, framework);
      }
      ts.forEachChild(node, discover);
    };
    discover(source);
    const visit = (node: import('typescript').Node) => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const owner = node.expression.expression.getText(source);
        const framework = routerNames.get(owner);
        if (framework) {
          const method = node.expression.name.text.toLowerCase();
          const router = `${file}:${owner}`;
          const add = (verbs: string[], pathname: string, handlers: readonly import('typescript').Expression[]) => {
            for (const verb of verbs) locals.push({ method: verb.toUpperCase(), path: routePath(normalize(pathname)), framework, file, line: location(node), router,
              middleware: handlers.slice(0, -1).map((handler) => handler.getText(source)), controller: handlers.at(-1) && (ts.isIdentifier(handlers.at(-1)!) || ts.isPropertyAccessExpression(handlers.at(-1)!)) ? handlers.at(-1)!.getText(source) : undefined });
          };
          const first = node.arguments[0];
          const pathname = literal(first);
          if (pathname !== undefined) add(staticRoutes(method), pathname, node.arguments.slice(1));
          if (method === 'route' && first && ts.isObjectLiteralExpression(first)) {
            const props = new Map(first.properties.flatMap((prop) => ts.isPropertyAssignment(prop) ? [[prop.name.getText(source).replace(/['"]/g, ''), prop.initializer] as const] : []));
            const position = literal(props.get('url')) ?? literal(props.get('path'));
            const methods = props.get('method');
            const preHandler = props.get('preHandler');
            if (position && methods) add((ts.isArrayLiteralExpression(methods) ? methods.elements : [methods]).flatMap((item) => staticRoutes(literal(item)?.toLowerCase() ?? '')),
              position, [preHandler, props.get('handler')].filter((item): item is import('typescript').Expression => !!item));
          }
          if (['use', 'route'].includes(method) && pathname !== undefined) {
            const child = node.arguments.at(-1)?.getText(source);
            if (child && routerNames.has(child) && child !== owner) mounts.push({ parent: router, child: `${file}:${child}`, prefix: pathname, middleware: node.arguments.slice(1, -1).map((item) => item.getText(source)) });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  const expand = (route: Route, router: string, seen: Set<string>): Route[] => {
    if (seen.has(router)) return [];
    const parents = mounts.filter((mount) => mount.child === router);
    if (!parents.length) return [route];
    return parents.flatMap((parent) => expand({ ...route, path: normalize(parent.prefix, route.path), middleware: [...parent.middleware, ...route.middleware] }, parent.parent, new Set([...seen, router])));
  };
  for (const { router, ...route } of locals) results.push(...expand(route, router, new Set()));
  return results;
}

export async function collectRoutes(dir: string): Promise<Route[]> {
  const root = path.resolve(dir);
  const files = await listFiles(root, codePattern);
  const [laravel, javascript] = await Promise.all([laravelRoutes(root, files), javascriptRoutes(root, files)]);
  return [...laravel, ...javascript].sort((a, b) => a.framework.localeCompare(b.framework) || a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}

export function routesToSpec(rows: Route[], title: string) {
  const paths: Record<string, Record<string, unknown>> = Object.create(null);
  for (const row of rows) {
    for (const method of row.method === 'ANY' ? httpMethods : [row.method.toLowerCase()]) {
      const parameters = [...row.path.matchAll(/\{([^}]+)\}/g)].map((match) => ({ name: match[1], in: 'path', required: true, schema: { type: 'string' } }));
      (paths[row.path] ??= {})[method] = {
        ...(parameters.length ? { parameters } : {}),
        ...(row.middleware.length ? { 'x-middleware': row.middleware } : {}),
        ...(row.controller ? { 'x-controller': row.controller } : {}),
        ...(row.request && !['get', 'head'].includes(method) ? { requestBody: { content: { 'application/json': { schema: row.request } } } } : {}),
        responses: { '200': { description: 'Successful response', ...(row.response ? { content: { 'application/json': { schema: row.response } } } : {}) } }
      };
    }
  }
  return { openapi: '3.1.0', info: { title, version: '1.0.0' }, paths };
}

export async function routes(options: { dir: string; openapi?: boolean; out?: string }): Promise<TaskResult> {
  const root = path.resolve(options.dir);
  const rows = await collectRoutes(root);
  let output: string | undefined;
  if (options.openapi || options.out) {
    const file = configuredOutput(root, await loadConfig(root), 'routes', 'bati-openapi.json', options.out);
    output = await writeOutput(file, JSON.stringify(routesToSpec(rows, path.basename(root)), null, 2) + '\n');
  }
  const lines = [`${rows.length} routes`];
  let framework = '';
  for (const row of rows) {
    if (row.framework !== framework) lines.push(framework = row.framework);
    lines.push(`  ${row.method.padEnd(7)} ${row.path}${row.middleware.length ? '  [' + row.middleware.join(', ') + ']' : ''}${row.controller ? ' → ' + row.controller : ''}  ${row.controllerFile ?? row.file}:${row.controllerLine ?? row.line}`);
  }
  return { title: 'Project routes', output, lines: [...lines, ...(output ? [output] : [])], data: rows };
}
