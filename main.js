import { resolve } from 'node:path';
import { Desk } from './operations/desk.js';
import { Journal } from './operations/journal.js';
import { createCampusServer, startServer } from './web/controller.js';
import { bundleCampus, openCampusAssets } from './web/publish-assets.js';

const [action = 'serve', ...extras] = process.argv.slice(2);
const assetsPath = resolve(process.env.CAMPUS_ASSETS ?? 'build');
if (extras.length) throw new Error('入口命令不接受额外参数');

if (action === 'build') {
  const manifest = await bundleCampus(assetsPath);
  console.log(JSON.stringify(manifest, null, 2));
} else if (action === 'serve') {
  const port = Number(process.env.PORT ?? '4173');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('端口无效');
  const file = resolve(process.env.CAMPUS_STATE ?? '.state/journal.json');
  const [journal, assets] = await Promise.all([Journal.open(file), openCampusAssets(assetsPath)]);
  const server = await createCampusServer(new Desk(journal), assets);
  console.log('宿舍洗衣预约台 ' + await startServer(server, port));
} else {
  throw new Error('请使用 serve 或 build');
}
