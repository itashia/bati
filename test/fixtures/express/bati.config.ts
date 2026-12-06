export default {
  theme: { primary: '#123456' },
  ignore: ['scratch/**'],
  outputs: { classes: 'class-map.svg' },
  plugins: [{
    name: 'fixture',
    commands: [{
      name: 'echo',
      description: 'Echo arguments',
      async run(_context: { root: string }, args: string[]) {
        return { title: 'Echo', lines: args };
      }
    }]
  }]
};
