import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { ZodRawShape } from 'zod';
import type { FileInfo, TaskResult } from './types.js';
import { gradient, theme } from '../theme.js';

export interface PluginContext {
  root: string;
}

export interface PluginCommand {
  name: string;
  description: string;
  run: (context: PluginContext, args: string[]) => Promise<TaskResult>;
}

export interface Plugin {
  name: string;
  scanners?: Array<(context: PluginContext, file: Readonly<FileInfo>) => Promise<Partial<Pick<FileInfo, 'role'>> | undefined>>;
  generators?: PluginCommand[];
  commands?: PluginCommand[];
  mcpTools?: Array<{
    name: string;
    description: string;
    input: ZodRawShape;
    run: (context: PluginContext, args: Record<string, unknown>) => Promise<unknown>;
  }>;
}

export interface BatiConfig {
  theme: typeof theme & { gradient: string[] };
  ignore: string[];
  outputs: Record<string, string>;
  plugins: Plugin[];
}

export const defineConfig = <T extends { theme?: Partial<BatiConfig['theme']>; ignore?: string[]; outputs?: Record<string, string>; plugins?: Plugin[] }>(config: T): T => config;

export async function loadConfig(dir = '.'): Promise<BatiConfig> {
  const root = path.resolve(dir);
  const file = path.join(root, 'bati.config.ts');
  const defaults = { theme: { ...theme, gradient: [...gradient] }, ignore: [], outputs: {}, plugins: [] };
  if (process.env.BATI_CONFIG_DISABLED === '1') return defaults;
  try {
    await stat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return defaults;
    throw error;
  }

  const [{ createJiti }, { z }] = await Promise.all([import('jiti'), import('zod')]);
  const callable = z.custom<(...args: never[]) => unknown>((value) => typeof value === 'function', 'Expected a function');
  const name = z.string().regex(/^[a-z][a-z0-9_-]*$/);
  const command = z.object({ name, description: z.string().min(1), run: callable }).strict();
  const plugin = z.object({
    name,
    scanners: z.array(callable).optional(),
    generators: z.array(command).optional(),
    commands: z.array(command).optional(),
    mcpTools: z.array(command.extend({ input: z.record(z.custom((value) => value instanceof z.ZodType)) })).optional()
  }).strict();
  const color = z.string().regex(/^#[0-9a-f]{6}$/i);
  const colors = Object.fromEntries(Object.keys(theme).map((key) => [key, color.optional()]));
  const schema = z.object({
    theme: z.object({ ...colors, gradient: z.array(color).min(2).optional() }).strict().optional(),
    ignore: z.array(z.string().min(1)).optional(),
    outputs: z.record(z.string().min(1)).optional(),
    plugins: z.array(plugin).optional()
  }).strict();
  const config = schema.parse(await createJiti(import.meta.url, { moduleCache: false, fsCache: false }).import(file, { default: true }));
  const plugins = (config.plugins ?? []) as Plugin[];
  for (const names of [
    plugins.map((entry) => entry.name),
    plugins.flatMap((entry) => [...(entry.commands ?? []), ...(entry.generators ?? [])].map((item) => item.name)),
    plugins.flatMap((entry) => (entry.mcpTools ?? []).map((item) => item.name))
  ]) {
    if (new Set(names).size !== names.length) throw new Error('Duplicate plugin registration in bati.config.ts');
  }
  return { ...defaults, ...config, theme: { ...defaults.theme, ...config.theme }, plugins };
}

export function configuredOutput(root: string, config: BatiConfig, key: string, fallback: string, explicit?: string) {
  return explicit ? path.resolve(explicit) : path.resolve(root, config.outputs[key] ?? fallback);
}

export const pluginCommands = (config: BatiConfig) =>
  config.plugins.flatMap((plugin) => [...(plugin.commands ?? []), ...(plugin.generators ?? [])]);
