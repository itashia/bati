type Schema = Record<string, any>;

export function zodSource(spec: Schema) {
  const schemas: Record<string, Schema> = spec.components?.schemas ?? {};
  const code = (schema: Schema | boolean | undefined): string => {
    if (schema === false) return 'z.never()';
    if (!schema || schema === true) return 'z.unknown()';
    let value = 'z.unknown()';
    const combine = (items: string[], operator: 'union' | 'intersection') => items.length < 2 ? items[0] ?? 'z.unknown()' :
      operator === 'union' ? `z.union([${items.join(', ')}])` : items.reduce((a, b) => `z.intersection(${a}, ${b})`);
    if (typeof schema.$ref === 'string') {
      const key = schema.$ref.split('/').at(-1)?.replace(/~1/g, '/').replace(/~0/g, '~') ?? '';
      if (Object.hasOwn(schemas, key)) value = `z.lazy(() => schemas[${JSON.stringify(key)}])`;
    } else if (schema.allOf) value = combine(schema.allOf.map(code), 'intersection');
    else if (schema.oneOf || schema.anyOf) value = combine((schema.oneOf ?? schema.anyOf).map(code), 'union');
    else if (Array.isArray(schema.type)) value = combine(schema.type.map((type: string) => code({ ...schema, type, nullable: false })), 'union');
    else if (schema.enum || Object.hasOwn(schema, 'const')) value = combine((schema.enum ?? [schema.const]).map((item: unknown) => item === null ? 'z.null()' :
      ['string', 'number', 'boolean'].includes(typeof item) ? `z.literal(${JSON.stringify(item)})` : 'z.unknown()'), 'union');
    else if (schema.type === 'object' || schema.properties || schema.additionalProperties) {
      value = `z.object({${Object.entries<Schema>(schema.properties ?? {}).map(([key, child]) => `[${JSON.stringify(key)}]: ${code(child)}${schema.required?.includes(key) ? '' : '.optional()'}`).join(', ')}})`;
      if (schema.additionalProperties === false) value += '.strict()';
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') value += `.catchall(${code(schema.additionalProperties)})`;
      else value += '.passthrough()';
    } else if (schema.type === 'array') value = `z.array(${code(schema.items)})`;
    else if (schema.type === 'null') value = 'z.null()';
    else if (schema.type === 'integer') value = 'z.number().int()';
    else if (schema.type === 'number') value = 'z.number()';
    else if (schema.type === 'boolean') value = 'z.boolean()';
    else if (schema.type === 'string') {
      value = 'z.string()';
      if (['email', 'uuid', 'url', 'datetime'].includes(schema.format)) value += `.${schema.format}()`;
      if (schema.format === 'date-time') value += '.datetime({ offset: true })';
      if (schema.pattern) value += `.regex(new RegExp(${JSON.stringify(schema.pattern)}))`;
    }
    const bounds: [string, string][] = schema.type === 'string' ? [['minLength', 'min'], ['maxLength', 'max']] :
      schema.type === 'array' ? [['minItems', 'min'], ['maxItems', 'max']] :
      ['number', 'integer'].includes(schema.type) ? [['minimum', 'min'], ['maximum', 'max']] : [];
    for (const [name, method] of bounds) if (typeof schema[name] === 'number') value += `.${method}(${schema[name]})`;
    return schema.nullable ? value + '.nullable()' : value;
  };
  return `export const schemas: Record<string, z.ZodTypeAny> = {\n${Object.entries(schemas).map(([name, schema]) => `  [${JSON.stringify(name)}]: ${code(schema)},`).join('\n')}\n};`;
}

export function querySource(ops: Array<{ name: string; method: string; argsType: string; argsOptional: boolean }>) {
  return ops.map(({ name, method, argsType, argsOptional }) => {
    const hook = 'use' + name[0].toUpperCase() + name.slice(1);
    if (method === 'GET' || method === 'HEAD') return `export function ${hook}(client: Client, args${argsOptional ? '?' : ''}: Omit<${argsType}, 'signal'>) {
      return useQuery({ queryKey: [${JSON.stringify(name)}, args], queryFn: ({ signal }) => client[${JSON.stringify(name)}]({ ...args, signal }) });
    }`;
    return `export function ${hook}(client: Client) {
      return useMutation({ mutationFn: (args: ${argsType}${argsOptional ? ' | void' : ''}) => client[${JSON.stringify(name)}](args${argsOptional ? ' ?? undefined' : ''}) });
    }`;
  }).join('\n\n');
}
