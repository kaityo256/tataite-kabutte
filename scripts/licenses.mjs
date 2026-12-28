import { copyFile, readFile, writeFile } from 'node:fs/promises';

const libraries = [
  ['qrcode', 'license'], ['jsqr', 'LICENSE'], ['pako', 'LICENSE'],
  ['dijkstrajs', 'LICENSE.md'], ['pngjs', 'LICENSE'],
];
const notices = await Promise.all(libraries.map(async ([name, filename]) =>
  `===== ${name} =====\n${await readFile(new URL(`../node_modules/${name}/${filename}`, import.meta.url), 'utf8')}`,
));
await writeFile(new URL('../dist/assets/THIRD_PARTY_LICENSES.txt', import.meta.url), notices.join('\n\n'));
await copyFile(new URL('../LICENSE', import.meta.url), new URL('../dist/LICENSE', import.meta.url));
