export default {
  entry: { cli: 'src/cli.tsx', 'core/config': 'src/core/config.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node20',
  splitting: true,
  clean: true,
  sourcemap: true,
  skipNodeModulesBundle: true,
  outDir: 'dist',
  esbuildOptions(options) {
    options.legalComments = 'none';
  }
};
