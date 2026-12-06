import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { configuredOutput, loadConfig } from './config.js';
import { listFiles, writeOutput } from './files.js';
import type { TaskResult } from './types.js';

export const codePattern = '**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,php}';

export interface DependencyFile {
  path: string;
  lines: number;
  complexity: number;
  exports: string[];
  importedBy: number;
  imports: number;
}

export interface DependencyEdge {
  from: string;
  to: string;
  imports: string[];
  lines: number[];
}

export interface DependencyGraph {
  root: string;
  files: DependencyFile[];
  edges: DependencyEdge[];
  cycles: string[][];
  orphans: string[];
  unusedExports: { file: string; name: string }[];
  godModules: string[];
}

function cycleGroups(paths: string[], edges: DependencyEdge[]) {
  const adjacency = new Map(paths.map((file) => [file, [] as string[]]));
  const reverse = new Map(paths.map((file) => [file, [] as string[]]));
  for (const { from, to } of edges) {
    adjacency.get(from)!.push(to);
    reverse.get(to)!.push(from);
  }
  const visited = new Set<string>();
  const order: string[] = [];
  for (const start of paths) {
    if (visited.has(start)) continue;
    const stack: [string, number][] = [[start, 0]];
    visited.add(start);
    while (stack.length) {
      const current = stack.at(-1)!;
      const next = adjacency.get(current[0])![current[1]++];
      if (next === undefined) order.push(stack.pop()![0]);
      else if (!visited.has(next)) {
        visited.add(next);
        stack.push([next, 0]);
      }
    }
  }
  visited.clear();
  const result: string[][] = [];
  for (const start of order.reverse()) {
    if (visited.has(start)) continue;
    const stack = [start];
    const group = [start];
    visited.add(start);
    while (stack.length) {
      for (const next of reverse.get(stack.pop()!)!) {
        if (visited.has(next)) continue;
        visited.add(next);
        stack.push(next);
        group.push(next);
      }
    }
    if (group.length > 1 || adjacency.get(start)!.includes(start)) result.push(group.sort());
  }
  return result.sort((a, b) => a[0].localeCompare(b[0]));
}

function entrypoint(file: string) {
  return /(?:^|\/)(?:index|main|cli|server|middleware|page|layout|route|loading|error|not-found|instrumentation)\.[^.]+$|(?:^|\/)(?:pages|routes|migrations|tests?)\/|(?:\.config|\.test|\.spec)\.[^.]+$/i.test(file);
}

export async function analyzeDeps(dir: string): Promise<DependencyGraph> {
  const root = path.resolve(dir);
  const paths = (await listFiles(root, codePattern)).filter((file) => !/\.d\.[cm]?ts$/.test(file));
  const known = new Set(paths);
  const [{ default: ts }, php] = await Promise.all([import('typescript'), import('./php.js')]);
  const resolvePhp = paths.some((file) => file.endsWith('.php')) ? await php.phpResolver(root, known) : () => undefined;
  const compilerSettings = new Map<string, import('typescript').CompilerOptions>();
  const moduleCaches = new Map<import('typescript').CompilerOptions, import('typescript').ModuleResolutionCache>();
  const edges = new Map<string, DependencyEdge>();
  const files: DependencyFile[] = [];
  const add = (from: string, to: string | undefined, names: string[], line: number) => {
    if (!to || !known.has(to)) return;
    const key = JSON.stringify([from, to]);
    const edge = edges.get(key) ?? { from, to, imports: [], lines: [] };
    edge.lines = [...new Set([...edge.lines, line])];
    edge.imports = [...new Set([...edge.imports, ...names])];
    edges.set(key, edge);
  };
  const host = { ...ts.sys, directoryExists: ts.sys.directoryExists, realpath: ts.sys.realpath };
  const configFor = (abs: string) => {
    const start = path.dirname(abs);
    const cached = compilerSettings.get(start);
    if (cached) return cached;
    const config = ts.findConfigFile(start, (file) => !path.relative(root, file).startsWith('..') && ts.sys.fileExists(file)) ??
      ts.findConfigFile(start, (file) => !path.relative(root, file).startsWith('..') && ts.sys.fileExists(file), 'jsconfig.json');
    let compilerOptions: import('typescript').CompilerOptions = { allowJs: true, moduleResolution: ts.ModuleResolutionKind.Bundler };
    if (config) {
      const loaded = ts.readConfigFile(config, ts.sys.readFile);
      if (loaded.error) throw new Error(ts.flattenDiagnosticMessageText(loaded.error.messageText, '\n'));
      compilerOptions = { ...compilerOptions, ...ts.parseJsonConfigFileContent(loaded.config, ts.sys, path.dirname(config), undefined, config).options };
    }
    compilerSettings.set(start, compilerOptions);
    moduleCaches.set(compilerOptions, ts.createModuleResolutionCache(root, (value) => value, compilerOptions));
    return compilerOptions;
  };
  for (const file of paths) {
    const abs = path.join(root, file);
    const code = await readFile(abs, 'utf8');
    const exports = new Set<string>();
    let complexity = 1;
    if (file.endsWith('.php')) {
      const phpTarget = (node: import('./php.js').PhpNode): string | undefined => {
        if (node?.kind === 'magic' && node.value === '__DIR__') return path.dirname(abs);
        if (node?.kind === 'magic' && node.value === '__FILE__') return abs;
        if (node?.kind === 'bin' && node.type === '.') {
          const left = phpTarget(node.left);
          const right = phpTarget(node.right);
          if (left !== undefined && right !== undefined) return left + right;
        }
        return php.phpString(node);
      };
      for (const node of php.walkPhp(php.parsePhpSource(code, file))) {
        const line = node.loc?.start.line ?? 1;
        if (['if', 'while', 'for', 'foreach', 'case', 'catch', 'retif', 'matcharm'].includes(node.kind)) complexity++;
        if (node.kind === 'usegroup') for (const item of node.items) {
          const name = [node.name, item.name].filter(Boolean).join('\\');
          add(file, resolvePhp(name), ['*'], line);
        }
        if (node.kind === 'include') {
          const target = phpTarget(node.target);
          if (target) add(file, path.relative(root, path.resolve(path.dirname(abs), target)).split(path.sep).join('/'), [], line);
        }
        if (node.kind === 'name' && node.name.includes('\\')) add(file, resolvePhp(node.name), ['*'], line);
      }
    } else {
      const compilerOptions = configFor(abs);
      const source = ts.createSourceFile(abs, code, ts.ScriptTarget.Latest, true);
      const ref = (specifier: string, names: string[], node: import('typescript').Node) => {
        const resolved = ts.resolveModuleName(specifier, abs, compilerOptions, host, moduleCaches.get(compilerOptions)).resolvedModule?.resolvedFileName;
        const to = resolved ? path.relative(root, resolved).split(path.sep).join('/') : undefined;
        add(file, to, names, source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
      };
      const bindings = (name: import('typescript').BindingName): void => {
        if (ts.isIdentifier(name)) exports.add(name.text);
        else for (const element of name.elements) if (ts.isBindingElement(element)) bindings(element.name);
      };
      const visit = (node: import('typescript').Node) => {
        if (ts.isIfStatement(node) || ts.isIterationStatement(node, false) || ts.isCatchClause(node) || ts.isCaseClause(node) || ts.isConditionalExpression(node)) complexity++;
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
          const clause = node.importClause;
          const names = clause?.name ? ['default'] : [];
          const named = clause?.namedBindings;
          if (named && ts.isNamespaceImport(named)) names.push('*');
          else named?.elements.forEach((element) => names.push((element.propertyName ?? element.name).text));
          ref(node.moduleSpecifier.text, names, node);
        }
        if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && node.moduleReference.expression && ts.isStringLiteral(node.moduleReference.expression)) ref(node.moduleReference.expression.text, ['*'], node);
        if (ts.isExportDeclaration(node)) {
          const clause = node.exportClause;
          if (clause && ts.isNamedExports(clause)) clause.elements.forEach((element) => exports.add(element.name.text));
          else if (clause) exports.add(clause.name.text);
          if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
            ref(node.moduleSpecifier.text, clause && ts.isNamedExports(clause) ? clause.elements.map((element) => (element.propertyName ?? element.name).text) : ['*'], node);
          }
        }
        if (ts.isExportAssignment(node)) exports.add('default');
        const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
        if (modifiers?.some((item) => item.kind === ts.SyntaxKind.ExportKeyword)) {
          if (modifiers.some((item) => item.kind === ts.SyntaxKind.DefaultKeyword)) exports.add('default');
          else if (ts.isVariableStatement(node)) node.declarationList.declarations.forEach((item) => bindings(item.name));
          else if ((ts.isClassDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) && node.name) exports.add(node.name.text);
        }
        if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
          const target = node.arguments[0];
          if (target && ts.isStringLiteralLike(target)) ref(target.text, ['*'], node);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    files.push({ path: file, lines: code.split(/\r?\n/).length, complexity, exports: [...exports].sort(), importedBy: 0, imports: 0 });
  }
  const byPath = new Map(files.map((file) => [file.path, file]));
  const used = new Map<string, Set<string>>();
  for (const edge of edges.values()) {
    byPath.get(edge.from)!.imports++;
    byPath.get(edge.to)!.importedBy++;
    const names = used.get(edge.to) ?? new Set<string>();
    edge.imports.forEach((name) => names.add(name));
    used.set(edge.to, names);
  }
  return {
    root,
    files,
    edges: [...edges.values()],
    cycles: cycleGroups(paths, [...edges.values()]),
    orphans: files.filter((file) => !file.importedBy && !entrypoint(file.path)).map((file) => file.path),
    unusedExports: files.flatMap((file) => entrypoint(file.path) || used.get(file.path)?.has('*') ? [] :
      file.exports.filter((name) => !used.get(file.path)?.has(name)).map((name) => ({ file: file.path, name }))),
    godModules: files.filter((file) => file.imports >= 15 || (file.lines >= 500 && file.complexity >= 35)).map((file) => file.path)
  };
}

export async function deps(options: { dir: string; format?: string; out?: string; check?: boolean }): Promise<TaskResult> {
  const graph = await analyzeDeps(options.dir);
  const format = options.format;
  let output: string | undefined;
  if (format || options.out) {
    const extension = format ?? path.extname(options.out!).slice(1);
    if (!['svg', 'png', 'html', 'json'].includes(extension)) throw new Error('Dependency graph format must be svg, png, html, or json');
    const file = configuredOutput(graph.root, await loadConfig(graph.root), 'deps', `bati-deps.${extension}`, options.out);
    if (extension === 'json') output = await writeOutput(file, JSON.stringify(graph, null, 2));
    else {
      const { dependencyGraphic } = await import('./graph-view.js');
      output = await writeOutput(file, await dependencyGraphic(graph, extension));
    }
  }
  return {
    title: 'File dependencies',
    output,
    exitCode: options.check && graph.cycles.length > 0 ? 1 : 0,
    lines: [
      `${graph.files.length} files · ${graph.edges.length} imports · ${graph.cycles.length} circular groups`,
      ...graph.cycles.map((group) => `Cycle: ${group.join(', ')}`),
      `${graph.orphans.length} orphan files · ${graph.unusedExports.length} unused exports · ${graph.godModules.length} god modules`,
      ...(output ? [output] : [])
    ],
    data: graph
  };
}
