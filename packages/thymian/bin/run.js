#!/usr/bin/env node

import path from 'node:path';

import { getPluginNames, oclif } from '@thymian/common-cli';

const dirname = import.meta.dirname;
const args = process.argv.slice(2);

const thymianPath = import.meta.url.includes('node_modules')
  ? path.join(dirname, '..')
  : path.join(dirname, 'node_modules', '@thymian', 'cli');

const pluginsPath = import.meta.url.includes('node_modules')
  ? thymianPath
  : path.join(dirname, '..');

await oclif.execute({
  dir: thymianPath,
  loadOptions: {
    pluginAdditions: {
      // `next` answers in a project whose config does not load.
      core: await getPluginNames(args, {
        fallbackToDefault: args[0] === 'next',
      }),
      path: pluginsPath,
    },
    root: thymianPath,
  },
});
