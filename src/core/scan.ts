import { listFiles } from './files.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Project, Node } from 'ts-morph';
import PhpParser from 'php-parser';
import { loadConfig } from './config.js';
import type { ClassInfo, Edge, FileInfo, Lang, Member, ProjectModel } from './types.js';

export const IGNORE = [
  '**/node_modules/**',
  '**/vendor/**',
  '**/dist/**',
  '**/build/**',
  '**/.git/**',
  '**/.next/**',
  '**/storage/**',
  '**/coverage/**',
  '**/bootstrap/cache/**',
  '**/*.d.ts',
  '**/*.min.js'
];

const CODE = '**/*.{ts,tsx,js,jsx,mjs,cjs,php,vue}';

const langOf = (file: string): Lang => {
  const ext = path.extname(file);
  if (ext === '.php') return 'php';
  if (ext === '.ts' || ext === '.tsx') return 'ts';
  return 'js';
};

const nameOf = (n: any): string => {
  if (!n) return '';
  if (typeof n === 'string') return n;
  return nameOf(n.name);
};

const lastSegment = (s: string) => s.split('\\').filter(Boolean).pop() ?? s;

const phpType = (t: any): string => {
  if (!t) return '';
  const prefix = t.nullable ? '?' : '';
  if (t.kind === 'uniontype' || t.kind === 'intersectiontype') {
    return (t.types || []).map(phpType).join(t.kind === 'uniontype' ? '|' : '&');
  }
  return prefix + lastSegment(nameOf(t));
};

const parsePhp = (code: string, file: string, rel: string): ClassInfo[] => {
  const engine = new (PhpParser as any)({
    parser: { extractDoc: false, php8: true, suppressErrors: true },
    ast: { withPositions: false }
  });
  const out: ClassInfo[] = [];
  const handle = (n: any) => {
    if (!['class', 'interface', 'trait', 'enum'].includes(n.kind)) return;
    const name = nameOf(n.name);
    if (!name) return;
    const info: ClassInfo = {
      id: `${rel}::${name}`,
      name,
      kind: n.kind,
      file: rel,
      lang: 'php',
      implements: [],
      traits: [],
      props: [],
      methods: []
    };
    if (n.kind === 'interface') {
      const parents = (Array.isArray(n.extends) ? n.extends : n.extends ? [n.extends] : []).map((x: any) =>
        lastSegment(nameOf(x))
      );
      info.implements = parents;
    } else {
      if (n.extends) info.extends = lastSegment(nameOf(n.extends));
      info.implements = (n.implements || []).map((x: any) => lastSegment(nameOf(x)));
    }
    for (const b of n.body || []) {
      if (b.kind === 'propertystatement') {
        for (const p of b.properties || []) {
          info.props.push({
            name: nameOf(p.name),
            visibility: b.visibility || 'public',
            static: !!b.isStatic,
            type: phpType(p.type)
          });
        }
      } else if (b.kind === 'method') {
        info.methods.push({
          name: nameOf(b.name),
          visibility: b.visibility || 'public',
          static: !!b.isStatic,
          params: (b.arguments || [])
            .map((a: any) => `${a.type ? phpType(a.type) + ' ' : ''}$${nameOf(a.name)}`)
            .join(', '),
          returns: phpType(b.type)
        });
        if (nameOf(b.name) === '__construct') {
          for (const a of b.arguments || []) {
            if (a.flags || a.promote) {
              info.props.push({
                name: nameOf(a.name),
                visibility: 'private',
                static: false,
                type: phpType(a.type)
              });
            }
          }
        }
      } else if (b.kind === 'traituse') {
        info.traits.push(...(b.traits || []).map((t: any) => lastSegment(nameOf(t))));
      } else if (b.kind === 'classconstant') {
        for (const c of b.constants || []) {
          info.props.push({ name: nameOf(c.name), visibility: b.visibility || 'public', static: true });
        }
      }
    }
    out.push(info);
  };
  const walk = (nodes: any[]) => {
    for (const n of nodes || []) {
      if (n.kind === 'namespace') walk(n.children);
      else handle(n);
    }
  };
  const ast = engine.parseCode(code, file);
  walk(ast.children);
  return out;
};

const parseTs = (project: Project, abs: string, rel: string, lang: Lang): ClassInfo[] => {
  const sf = project.addSourceFileAtPath(abs);
  const out: ClassInfo[] = [];
  const vis = (m: any) => {
    const s = typeof m.getScope === 'function' ? m.getScope() : 'public';
    return String(s);
  };
  for (const c of sf.getClasses()) {
    const name = c.getName();
    if (!name) continue;
    const props: Member[] = c.getProperties().map((p) => ({
      name: p.getName(),
      visibility: vis(p),
      static: p.isStatic(),
      type: p.getTypeNode()?.getText()
    }));
    for (const ctor of c.getConstructors()) {
      for (const p of ctor.getParameters()) {
        if (p.isParameterProperty()) {
          props.push({
            name: p.getName(),
            visibility: String(p.getScope() ?? 'public'),
            static: false,
            type: p.getTypeNode()?.getText()
          });
        }
      }
    }
    const methods: Member[] = c.getMethods().map((m) => ({
      name: m.getName(),
      visibility: vis(m),
      static: m.isStatic(),
      params: m
        .getParameters()
        .map((p) => p.getName() + (p.getTypeNode() ? `: ${p.getTypeNode()!.getText()}` : ''))
        .join(', '),
      returns: m.getReturnTypeNode()?.getText()
    }));
    out.push({
      id: `${rel}::${name}`,
      name,
      kind: 'class',
      file: rel,
      lang,
      extends: c.getExtends()?.getExpression().getText().split('.').pop(),
      implements: c.getImplements().map((i) => i.getExpression().getText().split('.').pop() ?? ''),
      traits: [],
      props,
      methods
    });
  }
  for (const i of sf.getInterfaces()) {
    out.push({
      id: `${rel}::${i.getName()}`,
      name: i.getName(),
      kind: 'interface',
      file: rel,
      lang,
      implements: i.getExtends().map((e) => e.getExpression().getText().split('.').pop() ?? ''),
      traits: [],
      props: i.getProperties().map((p) => ({
        name: p.getName(),
        visibility: 'public',
        static: false,
        type: p.getTypeNode()?.getText()
      })),
      methods: i.getMethods().map((m) => ({
        name: m.getName(),
        visibility: 'public',
        static: false,
        params: m
          .getParameters()
          .map((p) => p.getName() + (p.getTypeNode() ? `: ${p.getTypeNode()!.getText()}` : ''))
          .join(', '),
        returns: m.getReturnTypeNode()?.getText()
      }))
    });
  }
  for (const e of sf.getEnums()) {
    out.push({
      id: `${rel}::${e.getName()}`,
      name: e.getName(),
      kind: 'enum',
      file: rel,
      lang,
      implements: [],
      traits: [],
      props: e.getMembers().map((m) => ({ name: m.getName(), visibility: 'public', static: true })),
      methods: []
    });
  }
  return out;
};

const ROLE_RULES: Array<[RegExp, string]> = [
  [/(^|\/)(tests?|__tests__|spec)(\/|$)|\.(test|spec)\.[a-z]+$/i, 'test'],
  [/migrations?\//i, 'migration'],
  [/controllers?(\/|\.|[A-Z])/i, 'controller'],
  [/middleware/i, 'middleware'],
  [/(models?|entit(y|ies))\//i, 'model'],
  [/repositor/i, 'repository'],
  [/services?(\/|\.|[A-Z])/i, 'service'],
  [/(requests?|dto|schemas?)\//i, 'dto'],
  [/providers?\//i, 'provider'],
  [/(jobs?|listeners?|events?|observers?)\//i, 'job'],
  [/(console|commands?)\//i, 'command'],
  [/(^|\/)use[A-Z]\w*\.[jt]sx?$/, 'hook'],
  [/\.(tsx|jsx|vue)$/, 'component'],
  [/routes?(\/|\.)/i, 'route'],
  [/config/i, 'config'],
  [/(types?|interfaces?|contracts?)\//i, 'contract'],
  [/(utils?|helpers?|lib)\//i, 'util']
];

const roleOf = (rel: string, classes: ClassInfo[]): string => {
  for (const c of classes) {
    const e = c.extends ?? '';
    if (/Controller$/.test(e)) return 'controller';
    if (/Model$/.test(e)) return 'model';
    if (/Middleware$/.test(e)) return 'middleware';
    if (/Command$/.test(e)) return 'command';
    if (/Migration$/.test(e)) return 'migration';
    if (/ServiceProvider$/.test(e)) return 'provider';
    if (/(TestCase|Test)$/.test(e)) return 'test';
  }
  for (const [re, role] of ROLE_RULES) if (re.test(rel)) return role;
  return classes.length ? 'class' : 'module';
};

const typeRefs = (s?: string): string[] => (s ? s.match(/[A-Z][A-Za-z0-9_]*/g) ?? [] : []);

export const scanProject = async (dir: string): Promise<ProjectModel> => {
  const root = path.resolve(dir);
  const config = await loadConfig(root);
  const entries = (await listFiles(root, CODE)).filter((file) => !/\.d\.ts$|\.min\.js$|^bootstrap\/cache\//.test(file));
  entries.sort();
  const tsProject = new Project({
    skipAddingFilesFromTsConfig: true,
    skipFileDependencyResolution: true,
    compilerOptions: { allowJs: true }
  });
  const files: FileInfo[] = [];
  const classes: ClassInfo[] = [];
  for (const rel of entries) {
    const abs = path.join(root, rel);
    const lang = langOf(rel);
    let found: ClassInfo[] = [];
    let lines = 0;
    try {
      const code = readFileSync(abs, 'utf8');
      lines = code.split('\n').length;
      if (lang === 'php') found = parsePhp(code, abs, rel);
      else if (!rel.endsWith('.vue')) found = parseTs(tsProject, abs, rel, lang);
    } catch {
      found = [];
    }
    classes.push(...found);
    const file = { path: rel, lang, role: roleOf(rel, found), lines, classes: found.map((c) => c.name) };
    for (const scanner of config.plugins.flatMap((plugin) => plugin.scanners ?? [])) {
      Object.assign(file, await scanner({ root }, file));
    }
    files.push(file);
  }
  const byName = new Map<string, ClassInfo>();
  for (const c of classes) if (!byName.has(c.name)) byName.set(c.name, c);
  const seen = new Set<string>();
  const edges: Edge[] = [];
  const add = (from: ClassInfo, toName: string | undefined, kind: Edge['kind']) => {
    if (!toName) return;
    const target = byName.get(toName);
    if (!target || target.id === from.id) return;
    const key = `${from.id}>${target.id}>${kind}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({ from: from.id, to: target.id, kind });
  };
  for (const c of classes) {
    add(c, c.extends, 'extends');
    c.implements.forEach((i) => add(c, i, 'implements'));
    c.traits.forEach((t) => add(c, t, 'uses'));
    const refs = new Set<string>();
    c.props.forEach((p) => typeRefs(p.type).forEach((r) => refs.add(r)));
    c.methods
      .filter((m) => m.name === 'constructor' || m.name === '__construct')
      .forEach((m) => typeRefs(m.params).forEach((r) => refs.add(r)));
    refs.forEach((r) => add(c, r, 'uses'));
  }
  return { root, files, classes, edges };
};

export const filterModel = (model: ProjectModel, query?: string): ProjectModel => {
  if (!query) return model;
  const q = query.toLowerCase();
  const hit = new Set(
    model.classes.filter((c) => c.name.toLowerCase().includes(q) || c.file.toLowerCase().includes(q)).map((c) => c.id)
  );
  const keep = new Set(hit);
  for (const e of model.edges) {
    if (hit.has(e.from)) keep.add(e.to);
    if (hit.has(e.to)) keep.add(e.from);
  }
  return {
    ...model,
    classes: model.classes.filter((c) => keep.has(c.id)),
    edges: model.edges.filter((e) => keep.has(e.from) && keep.has(e.to))
  };
};

export interface TreeRow {
  prefix: string;
  name: string;
  dir: boolean;
  role?: string;
  meta?: string;
}

interface TreeNode {
  name: string;
  children: Map<string, TreeNode>;
  file?: FileInfo;
}

export const treeRows = (model: ProjectModel): TreeRow[] => {
  const rootNode: TreeNode = { name: '', children: new Map() };
  for (const f of model.files) {
    let cur = rootNode;
    for (const part of f.path.split('/')) {
      if (!cur.children.has(part)) cur.children.set(part, { name: part, children: new Map() });
      cur = cur.children.get(part)!;
    }
    cur.file = f;
  }
  const rows: TreeRow[] = [];
  const walk = (node: TreeNode, indent: string) => {
    const kids = [...node.children.values()].sort((a, b) => {
      const ad = a.file ? 1 : 0;
      const bd = b.file ? 1 : 0;
      return ad - bd || a.name.localeCompare(b.name);
    });
    kids.forEach((k, i) => {
      const last = i === kids.length - 1;
      const prefix = indent + (last ? '└─ ' : '├─ ');
      if (k.file) {
        const cls = k.file.classes.length ? k.file.classes.slice(0, 3).join(', ') : '';
        rows.push({ prefix, name: k.name, dir: false, role: k.file.role, meta: cls });
      } else {
        rows.push({ prefix, name: k.name + '/', dir: true });
        walk(k, indent + (last ? '   ' : '│  '));
      }
    });
  };
  walk(rootNode, '');
  return rows;
};

export const roleStats = (model: ProjectModel): Array<[string, number]> => {
  const m = new Map<string, number>();
  for (const f of model.files) m.set(f.role, (m.get(f.role) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
};
