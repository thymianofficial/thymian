import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { mkdir, writeFile } from 'fs/promises';

// Serialises thymian's Journey for the docs build: the Tutorials order, and
// the diagram, are drawn from it.
const [journeyModule, targetJson] = process.argv.slice(2);

if (!journeyModule || !targetJson) {
  console.error(
    'Usage: node generate-journey.js <built-journey-module> <target-json-path>',
  );
  process.exit(1);
}

try {
  const { JOURNEY } = await import(pathToFileURL(resolve(journeyModule)).href);

  await mkdir(dirname(targetJson), { recursive: true });
  await writeFile(targetJson, `${JSON.stringify(JOURNEY, null, 2)}\n`);

  console.log('Serialised the Journey to', targetJson);
} catch (error) {
  console.error('Failed to serialise the Journey');
  console.error(error);
  process.exit(1);
}
