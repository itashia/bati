export type Lang = 'ts' | 'js' | 'php';

export interface Member {
  name: string;
  visibility: string;
  static: boolean;
  type?: string;
  params?: string;
  returns?: string;
}

export interface ClassInfo {
  id: string;
  name: string;
  kind: 'class' | 'interface' | 'trait' | 'enum';
  file: string;
  lang: Lang;
  extends?: string;
  implements: string[];
  traits: string[];
  props: Member[];
  methods: Member[];
}

export interface FileInfo {
  path: string;
  lang: Lang;
  role: string;
  lines: number;
  classes: string[];
}

export interface Edge {
  from: string;
  to: string;
  kind: 'extends' | 'implements' | 'uses';
}

export interface ProjectModel {
  root: string;
  files: FileInfo[];
  classes: ClassInfo[];
  edges: Edge[];
}

export interface TaskResult {
  title: string;
  lines: string[];
  output?: string;
  data?: unknown;
  exitCode?: number;
}
