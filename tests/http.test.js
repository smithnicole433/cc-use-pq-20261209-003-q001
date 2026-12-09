import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Desk } from '../operations/desk.js';
import { Journal } from '../operations/journal.js';
import { closeServer, createCampusServer, startServer } from '../web/controller.js';
import { bundleCampus, openCampusAssets } from '../web/publish-assets.js';

const date = '2026-12-09';
const clock = () => new Date('2026-12-09T08:00:00.000Z');
const endpoint = '/api/residents/lin/';
const morning = { room: 'north', day: date, start: '17:00' };
const checkStatus = async (reply, status) => {
  assert.equal(reply.status, status);
  return reply.json();
};

async function launch(t) {
  const directory = await mkdtemp(join(tmpdir(), 'laundry-http-'));
  const assetPath = join(directory, 'build');
  const manifest = await bundleCampus(assetPath);
  const assets = await openCampusAssets(assetPath);
  const journal = await Journal.open(join(directory, 'state.json'));
  const errors = [];
  const server = await createCampusServer(new Desk(journal, clock), assets, { error: error => errors.push(error) });
  const origin = await startServer(server);
  t.after(async () => {
    await closeServer(server);
    await rm(directory, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  const get = path => fetch(origin + path);
  const post = (path, value) => fetch(origin + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(value),
  });
  return { origin, get, post, manifest, assetPath };
}

test('默认首页直出设施、时段及资格，未加载脚本仍能读到状态', async t => {
  const { get } = await launch(t);
  const reply = await get('/?person=yu');
  assert.equal(reply.status, 200);
  assert.equal(reply.headers.get('cache-control'), 'no-store');
  const html = await reply.text();
  assert.match(html, /data-person="yu"/);
  assert.match(html, /北苑洗衣间.*\n.*当前宿舍不可预约/);
  assert.match(html, /aria-label="预约北苑洗衣间 17:00" disabled/);
  assert.match(html, /aria-label="预约东苑洗衣间 17:00">/);
  assert.match(html, /\/assets\/split\/campus\.js/);
  assert.match(html, /<form method="get" action="\/"/);
});

test('整包与细分包都使用可核对构建，缓存仅对带哈希资源长期开放', async t => {
  const { get, origin, manifest } = await launch(t);
  const fullSource = await get('/?delivery=full').then(response => response.text());
  assert.match(fullSource, /\/assets\/full\/campus\.js/);
  assert.equal(manifest.builds.full.length, 1);
  const splitEntry = manifest.builds.split.find(item => item.entry);
  const chunk = manifest.builds.split.find(item => item.facade === 'maintenance.js');
  assert.ok(splitEntry.bytes < manifest.builds.full[0].bytes);
  const entry = await get('/assets/split/' + splitEntry.name);
  assert.equal(entry.headers.get('cache-control'), 'no-cache');
  const result = await get('/assets/split/' + chunk.name);
  assert.equal(result.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(Number(result.headers.get('content-length')), chunk.bytes);
  assert.equal(result.headers.get('etag'), '"' + chunk.sha256 + '"');
  const cached = await fetch(origin + '/assets/split/' + chunk.name, { headers: { 'If-None-Match': result.headers.get('etag') } });
  assert.equal(cached.status, 304);
  assert.equal(await cached.text(), '');
  assert.equal((await get('/assets/full/' + chunk.name)).status, 404);
});

test('预约、停机和同日改约由不同公开入口办理并经过同一票面', async t => {
  const { get, post } = await launch(t);
  const first = await checkStatus(await post(endpoint + 'book', { ...morning, request: 'scenario-book' }), 201);
  assert.equal(first.ticket.status, 'booked');
  assert.equal(first.ticket.revision, 1);
  const closure = await checkStatus(await post('/api/maintenance', {
    room: 'north', day: date, starts: ['17:00'], reason: '更换部件', request: 'scenario-stop',
  }), 201);
  assert.deepEqual(closure.stop.affected, [first.ticket.id]);
  const out = await checkStatus(await get(endpoint + 'tickets/T1'), 200);
  assert.equal(out.ticket.revision, 2);
  assert.equal(out.ticket.status, 'displaced');
  const old = await checkStatus(await post(endpoint + 'cancel/T1',
    { revision: 1, request: 'scenario-stale' }), 409);
  assert.equal(old.code, 'stale-ticket');
  assert.equal(old.details.actual, 2);
  const recovery = await checkStatus(await post(endpoint + 'move/T1', {
    request: 'scenario-move', revision: 2, room: 'north', day: date, start: '18:00',
  }), 200);
  assert.equal(recovery.ticket.status, 'booked');
  assert.equal(recovery.ticket.revision, 3);
  const view = await checkStatus(await get(endpoint + 'availability?day=' + date), 200);
  assert.deepEqual(view.rooms[0].slots.slice(0, 2).map(slot => [slot.stopped, slot.free]),
    [[true, 0], [false, 1]]);
});

test('交班表按服务日输出汇总，格式和受影响处理与 JSON 一致', async t => {
  const { get, post } = await launch(t);
  await checkStatus(await post(endpoint + 'book', { ...morning, request: 'report-book' }), 201);
  await checkStatus(await post('/api/maintenance', {
    room: 'north', day: date, starts: ['17:00'], reason: '检修', request: 'report-stop',
  }), 201);
  const report = await checkStatus(await get('/api/handoff?day=' + date), 200);
  assert.deepEqual(report.totals, { booked: 0, displaced: 1, cancelled: 0 });
  assert.deepEqual(report.stoppages.map(stop => [stop.id, stop.total]), [['M1', 1]]);
  assert.equal(report.stoppages[0].outcomes.pending, 1);
  const download = await get('/api/handoff/export?day=' + date);
  assert.equal(download.headers.get('content-disposition'), 'attachment; filename="campus-2026-12-09.tsv"');
  const text = await download.text();
  assert.match(text, /2026-12-09\t北苑洗衣间\t17:00\t停机\t0\t1\t0\t0\t0\t0/);
  assert.match(text, /^M1\t17:00–17:45\t停机中\t1\t1\t0\t0\t0$/m);
  assert.doesNotMatch(text, /林青|\bT1\b/);
  const next = await checkStatus(await get('/api/handoff?day=2026-12-10'), 200);
  assert.deepEqual(next.stoppages, []);
  assert.deepEqual(next.totals, { booked: 0, displaced: 0, cancelled: 0 });
});

test('角色、媒体类型、方法、无效对象及请求大小有明确合同', async t => {
  const { get, post, origin } = await launch(t);
  assert.equal((await checkStatus(await get('/?person=ghost'), 404)).code, 'student');
  assert.equal((await checkStatus(await get('/?delivery=third'), 400)).code, 'delivery');
  assert.equal((await checkStatus(await get('/?day=' + date + '&day=' + date), 400)).code, 'parameter');
  const methodError = await get(endpoint + 'book');
  assert.equal(methodError.headers.get('allow'), 'POST');
  assert.equal((await checkStatus(methodError, 405)).code, 'method');
  const raw = await fetch(origin + endpoint + 'book', { method: 'POST', body: '{}' });
  assert.equal((await checkStatus(raw, 415)).code, 'media-type');
  assert.equal((await checkStatus(await post(endpoint + 'book', null), 400)).code, 'json');
  assert.equal((await checkStatus(await post(endpoint + 'book', { blob: 'x'.repeat(32769) }), 413)).code, 'request-size');
  assert.equal((await checkStatus(await post(endpoint + 'book', {
    ...morning, room: 'east', request: 'lack-access',
  }), 403)).code, 'access');
  assert.equal((await checkStatus(await get('/api/residents/lin/tickets/T400'), 404)).code, 'ticket');
});

test('重复操作在 HTTP 上使用同一响应身份，变更请求不能抢占已用编号', async t => {
  const { post, get } = await launch(t);
  const params = { ...morning, request: 'duplicate-sample' };
  const first = await checkStatus(await post(endpoint + 'book', params), 201);
  const retry = await checkStatus(await post(endpoint + 'book', params), 200);
  assert.equal(retry.replayed, true);
  assert.deepEqual(retry.ticket, first.ticket);
  assert.equal(retry.generation, first.generation);
  const conflict = await checkStatus(await post(endpoint + 'book', { ...params, start: '20:00' }), 409);
  assert.equal(conflict.code, 'request-conflict');
  const tickets = await checkStatus(await get(endpoint + 'tickets'), 200);
  assert.equal(tickets.length, 1);
  const other = await checkStatus(await get('/api/residents/he/tickets/T1'), 404);
  assert.equal(other.code, 'ticket');
});

test('构建破损在启动阶段被发现，不发布错误的资源正文', async t => {
  const { manifest, assetPath } = await launch(t);
  const receipts = manifest.builds.split.find(item => item.facade === 'receipts.js');
  await writeFile(join(assetPath, 'split', receipts.name), 'export {};');
  await assert.rejects(openCampusAssets(assetPath), /资源清单与文件不符/);
});

test('候补邀请经 HTTP 保留名额、可重复确认并拒绝晚到确认', async t => {
  const { get, post } = await launch(t);
  const slot = { room: 'commons', day: date, start: '17:00' };
  const first = await checkStatus(await post('/api/residents/lin/book', { ...slot, request: 'wait-http-lin' }), 201);
  await checkStatus(await post('/api/residents/he/book', { ...slot, request: 'wait-http-he' }), 201);
  const joined = await checkStatus(await post('/api/residents/xue/wait', { ...slot, request: 'wait-http-join' }), 201);
  assert.equal(joined.entry.position, 1);
  const mine = '/api/residents/xue/';
  const view = await checkStatus(await get(mine + 'availability?day=' + date), 200);
  assert.equal(view.rooms[2].slots[0].free, 0);
  assert.equal(view.rooms[2].slots[0].waiting, 1);
  assert.deepEqual(view.waitlist.map(entry => [entry.id, entry.status, entry.position]), [['W1', 'waiting', 1]]);
  assert.equal((await checkStatus(await get(mine + 'tickets'), 200)).length, 0);
  await checkStatus(await post('/api/residents/lin/cancel/' + first.ticket.id, {
    revision: 1, request: 'wait-http-cancel',
  }), 200);
  const invited = await checkStatus(await get(mine + 'waitlist'), 200);
  assert.equal(invited[0].status, 'invited');
  assert.ok(invited[0].remainingMs > 0);
  const walkIn = await checkStatus(await post('/api/residents/yu/book', { ...slot, request: 'wait-http-walkin' }), 409);
  assert.equal(walkIn.code, 'full');
  const confirmed = await checkStatus(await post(mine + 'confirm/W1', { request: 'wait-http-confirm' }), 200);
  assert.equal(confirmed.ticket.id, 'T3');
  assert.equal(confirmed.ticket.status, 'booked');
  const repeat = await checkStatus(await post(mine + 'confirm/W1', { request: 'wait-http-repeat' }), 200);
  assert.equal(repeat.alreadyConfirmed, true);
  assert.equal(repeat.ticket.id, 'T3');
  assert.equal((await checkStatus(await get(mine + 'tickets'), 200)).length, 1);
  const ticket = await checkStatus(await get(mine + 'tickets/T3'), 200);
  assert.equal(ticket.wait.status, 'confirmed');
  assert.equal((await checkStatus(await post(mine + 'book', {
    ...slot, request: 'wait-http-second',
  }), 409)).code, 'daily-limit');
  const listed = await checkStatus(await get(mine + 'waitlist'), 200);
  assert.deepEqual(listed.map(entry => [entry.id, entry.status, entry.ticketId]), [['W1', 'confirmed', 'T3']]);
});

test('获邀人在别处预约后名额顺延，旧链接不能确认', async t => {
  const { get, post } = await launch(t);
  const day2 = '2026-12-10';
  const slot = { room: 'commons', day: day2, start: '17:00' };
  const lin = await checkStatus(await post('/api/residents/lin/book', { ...slot, request: 'wait2-lin' }), 201);
  await checkStatus(await post('/api/residents/he/book', { ...slot, request: 'wait2-he' }), 201);
  await checkStatus(await post('/api/residents/xue/wait', { ...slot, request: 'wait2-xue' }), 201);
  await checkStatus(await post('/api/residents/yu/wait', { ...slot, request: 'wait2-yu' }), 201);
  await checkStatus(await post('/api/residents/lin/cancel/' + lin.ticket.id, {
    revision: 1, request: 'wait2-cancel',
  }), 200);
  const invited = await checkStatus(await get('/api/residents/xue/waitlist'), 200);
  assert.deepEqual(invited.map(entry => entry.status), ['invited']);
  const elsewhere = await checkStatus(await post('/api/residents/xue/book', {
    room: 'north', day: day2, start: '18:00', request: 'wait2-elsewhere',
  }), 201);
  const released = await checkStatus(await get('/api/residents/xue/waitlist'), 200);
  assert.deepEqual(released.map(entry => [entry.status, entry.reason]), [['released', 'booked-elsewhere']]);
  const promoted = await checkStatus(await get('/api/residents/yu/waitlist'), 200);
  assert.deepEqual(promoted.map(entry => [entry.status, entry.remainingMs > 0]), [['invited', true]]);
  assert.equal((await checkStatus(await post('/api/residents/xue/confirm/W1', {
    request: 'wait2-stale',
  }), 409)).code, 'wait-closed');
  const yuTicket = await checkStatus(await post('/api/residents/yu/confirm/W2', { request: 'wait2-yu-confirm' }), 200);
  assert.equal(yuTicket.ticket.id, 'T4');
  assert.equal(yuTicket.ticket.day, day2);
  assert.equal(yuTicket.ticket.start, '17:00');
  assert.equal((await checkStatus(await get('/api/residents/xue/availability?day=' + day2), 200)).rooms[2].slots[0].free, 0);
  assert.equal((await checkStatus(await get('/api/handoff?day=' + day2), 200)).waitlist.confirmed, 1);
});

test('候补接口拒绝错误方法、越权身份与不合规参数', async t => {
  const { get, post } = await launch(t);
  const slot = { room: 'commons', day: date, start: '17:00' };
  assert.equal((await checkStatus(await get('/api/residents/lin/waitlist'), 200)).length, 0);
  assert.equal((await checkStatus(await get(endpoint + 'wait'), 405)).code, 'method');
  assert.equal((await checkStatus(await post(endpoint + 'wait', { room: 'north', day: date, start: '17:00', request: 'short' }), 400)).code, 'submission');
  await post('/api/residents/lin/book', { ...slot, request: 'limit-lin' });
  await post('/api/residents/he/book', { ...slot, request: 'limit-he' });
  assert.equal((await checkStatus(await post('/api/residents/xue/wait', { ...slot, request: 'limit-xue' }), 201)).entry.id, 'W1');
  assert.equal((await checkStatus(await post('/api/residents/xue/wait', { ...slot, room: 'north', start: '18:00', request: 'limit-xue2' }), 409)).code, 'waitlist-limit');
  assert.equal((await checkStatus(await post('/api/residents/yu/wait', { room: 'north', day: date, start: '17:00', request: 'limit-yu' }), 403)).code, 'access');
  assert.equal((await checkStatus(await post('/api/residents/lin/wait', {
    room: 'commons', day: date, start: '20:00', request: 'limit-lin2',
  }), 409)).code, 'daily-limit');
  assert.equal((await checkStatus(await post('/api/residents/yu/wait', {
    room: 'commons', day: date, start: '20:00', request: 'limit-yu2',
  }), 409)).code, 'waitlist-open');
  assert.equal((await checkStatus(await post('/api/residents/yu/wait', {
    ...slot, request: 'limit-yu3',
  }), 201)).entry.position, 2);
  assert.equal((await checkStatus(await post('/api/residents/he/leave/W1', { request: 'limit-he-leave' }), 404)).code, 'wait');
});
