import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright-core';
import { Desk } from '../operations/desk.js';
import { Journal } from '../operations/journal.js';
import { closeServer, createCampusServer, startServer } from '../web/controller.js';
import { bundleCampus, openCampusAssets } from '../web/publish-assets.js';
import { coldPage, measure, waitReady, weakMobile } from './measure.js';

const day = '2026-12-09';
const clock = () => new Date('2026-12-09T07:45:00.000Z');
const runner = process.env.CHROMIUM_EXECUTABLE ?? '/ms-playwright/chromium-1194/chrome-linux/chrome';

async function journey(browser, assets, file, mode) {
  const journal = await Journal.open(file);
  const server = await createCampusServer(new Desk(journal, clock), assets);
  let probe;
  try {
    const origin = await startServer(server);
    probe = await coldPage(browser);
    const { page } = probe;
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const path = '/?delivery=' + mode + '&day=' + day + '&person=lin';
    await page.goto(origin + path);
    await waitReady(page, 'availability');
    const initial = await measure(probe, 'availability');
    const first = await page.locator('#directory').innerText();
    assert.match(first, /余 2 台/);

    await page.getByRole('button', { name: '预约北苑洗衣间 17:00' }).click();
    await waitReady(page, 'book');
    const booking = await measure(probe, 'book');
    await page.getByRole('button', { name: '确认此时段' }).click();
    await page.getByText('已预约 T1', { exact: true }).waitFor();
    await page.getByRole('button', { name: '查看预约票' }).click();
    await waitReady(page, 'tickets');
    const ticket = await measure(probe, 'tickets');
    await page.getByText('预约有效 · v1', { exact: true }).waitFor();

    await page.getByRole('link', { name: '运营' }).click();
    await waitReady(page, 'staff');
    const staff = await measure(probe, 'staff');
    await page.getByRole('textbox', { name: '停机事由' }).fill('合成检修');
    await page.getByRole('checkbox', { name: '17:00' }).check();
    await page.getByRole('button', { name: '发布停机' }).click();
    await page.getByText('已发布 M1，影响 1 张预约票').waitFor();
    await page.getByRole('link', { name: '预约票' }).click();
    await waitReady(page, 'tickets');
    await page.getByRole('button', { name: '查看 T1' }).click();
    await waitReady(page, 'tickets');
    await page.getByText('待重新安置 · v2', { exact: true }).waitFor();
    await page.getByRole('combobox', { name: '替代时段' }).selectOption({ label: '北苑洗衣间 · 2026-12-09 18:00 · 余 2 台' });
    await page.getByRole('button', { name: '确认改约' }).click();
    await page.getByText('改约成功', { exact: true }).waitFor();
    const result = await page.locator('#task-panel').innerText();
    await page.getByRole('link', { name: '查余位' }).click();
    await waitReady(page, 'availability');
    const after = await page.locator('#directory').innerText();
    await page.getByRole('link', { name: '运营' }).click();
    await waitReady(page, 'staff');
    await page.getByRole('button', { name: '查看本日交班' }).click();
    await waitReady(page, 'shift');
    const shift = await measure(probe, 'shift');
    const shiftText = await page.getByText('有效预约 1 张 · 待安置 0 张 · 已取消 0 张 · 候补 0 人 · 已邀请 0 人', { exact: true }).innerText();
    const tsv = await page.evaluate(async () => {
      const url = document.querySelector('a[download]').href;
      const file = await fetch(url);
      return file.text();
    });
    assert.match(tsv, /^M1\t17:00–17:45\t停机中\t1\t0\t1\t0\t0$/m);
    assert.match(after, /17:00–17:45\s*停机/);
    assert.match(after, /18:00–18:45\s*余 1 台/);
    await page.getByRole('link', { name: '运营' }).click();
    await waitReady(page, 'staff');
    await page.getByRole('textbox', { name: '恢复说明 M1' }).fill('检修通过');
    await page.getByRole('button', { name: '恢复 M1' }).click();
    await page.getByText('洗衣间已恢复。受影响预约仍可办理改约。', { exact: true }).waitFor();
    await page.getByRole('link', { name: '查余位' }).click();
    await waitReady(page, 'availability');
    const restored = await page.locator('#directory').innerText();
    assert.match(restored, /17:00–17:45\s*余 2 台/);
    const reopened = await Journal.open(file);
    const persisted = new Desk(reopened, clock).ticket('lin', 'T1').ticket;
    assert.equal(persisted.start, '18:00');
    assert.deepEqual(persisted.history.map(event => event.type), ['book', 'stop', 'move']);
    assert.equal(new Desk(reopened, clock).stops()[0].ended !== null, true);
    assert.deepEqual(errors, []);
    return { initial, booking, ticket, staff, shift, business: { first, result, after, restored, shiftText, tsv } };
  } finally {
    if (probe) await probe.context.close();
    await closeServer(server);
  }
}

async function waitJourney(browser, assets, file) {
  const journal = await Journal.open(file);
  const server = await createCampusServer(new Desk(journal, clock), assets);
  let probe;
  try {
    const origin = await startServer(server);
    probe = await coldPage(browser);
    const { page } = probe;
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const get = path => fetch(origin + path);
    const post = (path, value) => fetch(origin + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
    });
    const status = async (reply, expected) => {
      assert.equal(reply.status, expected);
      return reply.json();
    };
    const base = '/api/residents/';
    const slot = { room: 'commons', day, start: '17:00' };
    await status(await post(base + 'lin/book', { ...slot, request: 'wait-seed-lin' }), 201);
    await status(await post(base + 'he/book', { ...slot, request: 'wait-seed-he' }), 201);
    const joined = await status(await post(base + 'xue/wait', { ...slot, request: 'wait-join-xue' }), 201);
    assert.equal(joined.entry.position, 1);
    assert.equal((await status(await get(base + 'xue/waitlist'), 200))[0].status, 'waiting');
    assert.equal((await status(await post(base + 'xue/book', { ...slot, request: 'wait-xue-book' }), 409)).code, 'full');

    await page.goto(origin + '/?delivery=split&day=' + day + '&person=xue');
    await waitReady(page, 'availability');
    const before = await page.locator('#directory').innerText();
    assert.match(before, /已约满 · 候补 1 人/);

    await status(await post(base + 'lin/cancel/T1', { revision: 1, request: 'wait-cancel-lin' }), 200);
    await page.reload();
    await waitReady(page, 'availability');
    await page.getByRole('button', { name: '预约活动中心洗衣间 17:00' }).click();
    await waitReady(page, 'wait');
    await page.getByText('已获邀请', { exact: false }).waitFor();
    assert.match(await page.locator('#task-panel').innerText(), /剩余 /);
    await page.getByRole('button', { name: '确认候补' }).click();
    await page.getByText('已确认 T3', { exact: false }).waitFor();
    const confirmed = await status(await post(base + 'xue/confirm/W1', { request: 'wait-confirm-again' }), 200);
    assert.equal(confirmed.ticket.id, 'T3');
    assert.equal(confirmed.alreadyConfirmed, true);
    const tickets = await status(await get(base + 'xue/tickets'), 200);
    assert.deepEqual(tickets.map(item => [item.id, item.status, item.wait?.status]), [['T3', 'booked', 'confirmed']]);
    assert.equal((await status(await post(base + 'xue/book', { ...slot, request: 'wait-second-ticket' }), 409)).code, 'daily-limit');

    const otherDay = '2026-12-10';
    const later = { room: 'commons', day: otherDay, start: '17:00' };
    await status(await post(base + 'lin/book', { ...later, request: 'wait-seed-lin2' }), 201);
    await status(await post(base + 'he/book', { ...later, request: 'wait-seed-he2' }), 201);
    const yuJoined = await status(await post(base + 'yu/wait', { ...later, request: 'wait-join-yu' }), 201);
    const xueJoined = await status(await post(base + 'xue/wait', { ...later, request: 'wait-join-xue2' }), 201);
    await status(await post(base + 'lin/cancel/T4', { revision: 1, request: 'wait-cancel-lin2' }), 200);
    const invited = await status(await get(base + 'yu/waitlist'), 200);
    assert.deepEqual(invited.filter(item => item.day === otherDay).map(item => [item.id, item.status]),
      [[yuJoined.entry.id, 'invited']]);
    const beforeBooking = await status(await get(base + 'xue/waitlist'), 200);
    assert.deepEqual(beforeBooking.filter(item => item.day === otherDay).map(item => item.status), ['waiting']);
    assert.equal((await status(await post(base + 'xue/book', {
      room: 'east', day: otherDay, start: '18:00', request: 'wait-xue-east',
    }), 403)).code, 'access');
    await status(await post(base + 'xue/book', { room: 'north', day: otherDay, start: '18:00', request: 'wait-xue-elsewhere' }), 201);
    const yuAfter = await status(await get(base + 'yu/waitlist'), 200);
    assert.deepEqual(yuAfter.filter(item => item.day === otherDay).map(item => item.status), ['invited']);
    const xueWait = (await status(await get(base + 'xue/waitlist'), 200)).find(item => item.day === otherDay);
    assert.equal(xueWait.status, 'released');
    assert.equal(xueWait.reason, 'booked-elsewhere');
    assert.equal((await status(await post(base + 'xue/confirm/' + xueWait.id, {
      request: 'wait-stale-confirm',
    }), 409)).code, 'wait-closed');
    const yuTicket = await status(await post(base + 'yu/confirm/' + yuJoined.entry.id, { request: 'wait-yu-confirm' }), 200);
    assert.equal(yuTicket.ticket.day, otherDay);
    assert.equal(yuTicket.ticket.start, '17:00');
    const held = await status(await get(base + 'xue/availability?day=' + otherDay), 200);
    assert.equal(held.rooms[2].slots[0].free, 0);
    assert.equal((await status(await post(base + 'he/book', { ...later, request: 'wait-hold-book' }), 409)).code, 'daily-limit');
    const reopened = await Journal.open(file);
    const persisted = new Desk(reopened, clock);
    assert.deepEqual(persisted.waitlist('xue').filter(item => item.day === otherDay).map(item => item.status), ['released']);
    assert.deepEqual(errors, []);
    return { origin, before, after: await page.locator('#directory').innerText() };
  } finally {
    if (probe) await probe.context.close();
    await closeServer(server);
  }
}

function hasChunk(stage, name) {
  return stage.scripts.some(resource => resource.pathname.includes('/' + name + '-'));
}

function validateRuns(full, split) {
  assert.deepEqual(full.business, split.business);
  assert.ok(full.initial.firstWasServerRendered && split.initial.firstWasServerRendered);
  assert.ok(split.initial.scriptTransfer > 0);
  assert.ok(split.initial.scriptTransfer <= 8 * 1024, '首屏脚本传输不超过 8 KiB');
  assert.ok(split.initial.scriptTransfer <= full.initial.scriptTransfer * 0.55);
  assert.equal(split.initial.scripts.length, 1);
  assert.equal(full.staff.scripts.length, 1);
  assert.ok(hasChunk(split.booking, 'reserve'));
  assert.ok(!hasChunk(split.booking, 'receipts'));
  assert.ok(hasChunk(split.ticket, 'receipts'));
  assert.ok(!hasChunk(split.ticket, 'maintenance'));
  assert.ok(hasChunk(split.staff, 'maintenance'));
  assert.ok(!hasChunk(split.staff, 'shift'));
  assert.ok(hasChunk(split.shift, 'shift'));
  for (const run of [split, full]) {
    assert.ok(run.initial.layoutShift <= 0.08);
    assert.equal(run.initial.viewport, run.initial.content);
    for (const sample of [run.initial, run.booking, run.ticket, run.staff, run.shift]) {
      assert.ok(Number.isFinite(sample.reached) && sample.reached > 0);
    }
  }
}

function report(run) {
  return Object.fromEntries(['initial', 'booking', 'ticket', 'staff', 'shift'].map(stage => {
    const { scripts, scriptTransfer, layoutShift, reached, viewport, content, scriptMs, layoutMs, tasksMs } = run[stage];
    return [stage, { scripts, scriptTransfer, layoutShift, reached, viewport, content, scriptMs, layoutMs, tasksMs }];
  }));
}

const temporary = await mkdtemp(join(tmpdir(), 'campus-browser-'));
let browser;
try {
  await bundleCampus(join(temporary, 'build'));
  const assets = await openCampusAssets(join(temporary, 'build'));
  browser = await chromium.launch({ executablePath: runner, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const full = await journey(browser, assets, join(temporary, 'full.json'), 'full');
  const split = await journey(browser, assets, join(temporary, 'split.json'), 'split');
  validateRuns(full, split);
  const waiting = await waitJourney(browser, assets, join(temporary, 'wait.json'));
  console.log(JSON.stringify({ chromium: browser.version(), network: weakMobile, full: report(full), split: report(split),
    waiting: { before: waiting.before, after: waiting.after },
    checked: ['页面首次呈现', '预约和停机影响', '改约与历史', '交班表和下载', '重启读取',
      '邀请窗口内确认', '确认前转去别处预约', '候补名额外流与重复确认', '运营恢复停机'] }, null, 2));
} finally {
  if (browser) await browser.close();
  await rm(temporary, { recursive: true, force: true });
}
