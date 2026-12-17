#!/usr/bin/env node

import path from 'node:path';

import { getPluginNames, oclif } from '@thymian/common-cli';

const dirname = import.meta.dirname;
const args = process.argv.slice(2);

oclif.settings.enableAutoTranspile = false;

const thymianPath = import.meta.url.includes('node_modules')
  ? path.join(dirname, 'node_modules', 'thymian')
  : path.join(dirname, '..');

const pluginsPath = import.meta.url.includes('node_modules')
  ? thymianPath
  : path.join(dirname, '..');

await oclif.execute({
  development: true,
  dir: import.meta.url,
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
