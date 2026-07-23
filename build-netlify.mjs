import { copyFile, mkdir, writeFile } from 'node:fs/promises';

const publicFiles = [
  'index.html',
  'styles.css',
  'camebol.css',
  'camebol-mark.png',
  'app.js',
];

const apiUrl = String(process.env.PLENARIO_API_URL || '').trim().replace(/\/+$/, '');
if (!apiUrl) {
  throw new Error('Missing PLENARIO_API_URL. Add the public Render URL in Netlify environment variables.');
}

await mkdir('dist', { recursive: true });
await Promise.all(publicFiles.map((file) => copyFile(file, `dist/${file}`)));
await writeFile(
  'dist/config.js',
  `window.PLENARIO_API_URL = ${JSON.stringify(apiUrl)};\n`,
  'utf8',
);

console.log(`Frontend prepared for API: ${apiUrl}`);
