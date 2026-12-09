import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { rollup } from 'rollup';

const source = fileURLToPath(new URL('./shell.js', import.meta.url));
export const modes = ['split', 'full'];
const digest = body => createHash('sha256').update(body).digest('hex');

async function compile(mode, directory) {
  const bundle = await rollup({ input: source });
  try {
    const { output } = await bundle.write({
      dir: directory,
      format: 'es',
      inlineDynamicImports: mode === 'full',
      entryFileNames: 'campus.js',
      chunkFileNames: '[name]-[hash].js',
    });
    return output.map(file => ({
      name: file.fileName,
      facade: file.facadeModuleId?.split('/').at(-1) ?? null,
      entry: file.isEntry,
      bytes: Buffer.byteLength(file.code),
      sha256: digest(file.code),
    }));
  } finally {
    await bundle.close();
  }
}

export async function bundleCampus(path) {
  const target = resolve(path);
  const staging = target + '.' + randomUUID();
  await mkdir(staging, { recursive: true });
  try {
    const builds = {};
    for (const mode of modes) {
      builds[mode] = await compile(mode, join(staging, mode));
    }
    const manifest = { schema: 1, builds };
    await writeFile(join(staging, 'asset-map.json'), JSON.stringify(manifest, null, 2) + '\n');
    await rm(target, { recursive: true, force: true });
    await rename(staging, target);
    return manifest;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function openCampusAssets(path) {
  let text;
  try {
    text = await readFile(join(path, 'asset-map.json'), 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await bundleCampus(path);
    text = await readFile(join(path, 'asset-map.json'), 'utf8');
  }
  const manifest = JSON.parse(text);
  if (manifest.schema !== 1) throw new Error('资源清单版本有误');
  const files = new Map();
  for (const mode of modes) {
    const entries = manifest.builds?.[mode];
    if (!Array.isArray(entries) || !entries.some(file => file.entry && file.name === 'campus.js')) {
      throw new Error('资源清单缺少主入口 ' + mode);
    }
    for (const file of entries) {
      if (!/^[a-zA-Z0-9_-]+\.js$/.test(file.name)) throw new Error('资源文件名无效');
      const pathName = '/assets/' + mode + '/' + file.name;
      const contents = await readFile(join(path, mode, file.name));
      if (contents.length !== file.bytes || digest(contents) !== file.sha256 || files.has(pathName)) {
        throw new Error('资源清单与文件不符 ' + pathName);
      }
      files.set(pathName, { contents, tag: '"' + file.sha256 + '"', entry: file.entry });
    }
  }
  return files;
}
