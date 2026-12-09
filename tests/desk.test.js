import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Desk } from '../operations/desk.js';
import { Journal, saveSnapshot } from '../operations/journal.js';
import { handoffText } from '../operations/handoff.js';

const day = '2026-12-09';
const at = '2026-12-09T08:00:00Z';
const choice = (room = 'north', start = '17:00') => ({ room, day, start });
const code = expected => error => error.code === expected;
let serial = 0;

async function setup(t, persist) {
  const dir = await mkdtemp(join(tmpdir(), 'laundry-tests-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'journal.json');
  const journal = await Journal.open(path, persist);
  let current = at;
  const clock = () => new Date(current);
  const desk = new Desk(journal, clock);
  const submit = (person, action, input = {}, target) => desk.submit(person,
    { request: 'sample-' + ++serial, ...input }, action, target);
  const book = (person, picked = choice()) => submit(person, 'book', picked);
  const stop = (starts = ['17:00'], room = 'north') => submit('staff', 'stop', { day, room, starts, reason: '滚筒维修' });
  const setTime = time => { current = time; };
  return { dir, path, desk, clock, submit, book, stop, setTime };
}

test('余位浏览和个人票读取隔离内部状态，拒绝读取另一人票据', async t => {
  const { desk, book } = await setup(t);
  const result = await book('lin');
  assert.equal(result.ticket.id, 'T1');
  assert.equal(desk.browse('lin', day).generation, 1);
  assert.equal(desk.browse('lin', day).rooms[0].slots[0].free, 1);
  const first = desk.tickets('lin');
  first[0].history[0].at.room = 'other';
  result.ticket.status = 'cancelled';
  assert.deepEqual(desk.tickets('he'), []);
  assert.equal(desk.ticket('lin', 'T1').ticket.history[0].at.room, 'north');
  assert.equal(desk.ticket('lin', 'T1').ticket.status, 'booked');
  assert.throws(() => desk.ticket('he', 'T1'), code('ticket'));
});

test('同时三人抢两台，容量不会超额，失败结果不消耗票号', async t => {
  const { desk, book } = await setup(t);
  const results = await Promise.allSettled([book('lin'), book('he'), book('xue')]);
  assert.deepEqual(results.map(item => item.status), ['fulfilled', 'fulfilled', 'rejected']);
  assert.equal(results[2].reason.code, 'full');
  assert.equal(desk.browse('lin', day).rooms[0].slots[0].free, 0);
  assert.equal((await book('xue', choice('commons'))).ticket.id, 'T3');
  assert.equal(desk.browse('lin', day).generation, 3);
});

test('同一身份并发争取不同设施仍只成功一次', async t => {
  const { desk, book } = await setup(t);
  const results = await Promise.allSettled([book('lin'), book('lin', choice('commons'))]);
  assert.equal(results[0].value.ticket.room, 'north');
  assert.equal(results[1].reason.code, 'daily-limit');
  assert.equal(desk.tickets('lin').length, 1);
  assert.equal(desk.browse('lin', day).rooms[2].slots[0].free, 2);
});

test('同一请求重发在重启和服务日过去后仍返回原回执', async t => {
  const { path, desk, clock, setTime } = await setup(t);
  const request = { request: 'idempotent-booking', ...choice() };
  const a = await desk.submit('lin', request, 'book');
  const b = await desk.submit('lin', request, 'book');
  assert.equal(a.generation, 1);
  assert.equal(a.replayed, false);
  assert.equal(b.replayed, true);
  assert.deepEqual(a.ticket, b.ticket);
  setTime('2026-12-12T08:00:00Z');
  const restarted = new Desk(await Journal.open(path), clock);
  const actual = await restarted.submit('lin', request, 'book');
  assert.deepEqual(actual, b);
  await assert.rejects(restarted.submit('lin', { ...request, room: 'commons' }, 'book'), code('request-conflict'));
  assert.equal(restarted.tickets('lin').length, 1);
});

test('请求编号按办理身份分隔，不吞掉两人的有效预约', async t => {
  const { desk } = await setup(t);
  const same = { request: 'same-human-input', ...choice() };
  const first = await desk.submit('lin', same, 'book');
  const second = await desk.submit('he', same, 'book');
  assert.equal(first.ticket.id, 'T1');
  assert.equal(second.ticket.id, 'T2');
  assert.equal(first.replayed, false);
  assert.equal(second.replayed, false);
  assert.equal(desk.tickets('he')[0].student, 'he');
});

test('发布停机同时关掉余位和更新需要安置的票', async t => {
  const { desk, book, stop } = await setup(t);
  const a = await book('lin');
  const b = await book('he');
  const other = await book('xue', choice('north', '18:00'));
  const result = await stop();
  assert.deepEqual(result.stop.affected, [a.ticket.id, b.ticket.id]);
  assert.equal(desk.ticket('xue', other.ticket.id).ticket.revision, 1);
  assert.deepEqual(desk.ticket('lin', a.ticket.id).ticket.history.map(item => item.type), ['book', 'stop']);
  assert.equal(desk.ticket('lin', a.ticket.id).ticket.status, 'displaced');
  assert.equal(desk.ticket('he', b.ticket.id).ticket.revision, 2);
  const view = desk.browse('lin', day).rooms[0].slots;
  assert.equal(view[0].free, 0);
  assert.equal(view[0].stopped, true);
  assert.equal(view[1].free, 1);
});

test('停机和预约遭遇竞争时完成状态一致，已有影响不会丢失', async t => {
  const { desk, book, stop } = await setup(t);
  const [booking, maintenance] = await Promise.all([book('lin'), stop()]);
  assert.deepEqual(maintenance.stop.affected, [booking.ticket.id]);
  assert.equal(desk.ticket('lin', booking.ticket.id).ticket.status, 'displaced');
  await assert.rejects(book('he'), code('stopped'));
  await assert.rejects(stop(['17:00', '18:00']), code('stop-overlap'));
  assert.equal(desk.stops().length, 1);
  assert.equal(desk.browse('lin', day).rooms[0].slots[1].stopped, false);
});

test('恢复后旧票继续待安置，新学生与改约者在同一容量上竞争', async t => {
  const { desk, book, stop, submit } = await setup(t);
  const { ticket } = await book('lin');
  const closed = await stop();
  const restored = await submit('staff', 'reopen', { reason: '检修通过' }, closed.stop.id);
  assert.equal(restored.stop.resolution, '检修通过');
  assert.equal(desk.ticket('lin', ticket.id).ticket.status, 'displaced');
  assert.equal(desk.browse('lin', day).rooms[0].slots[0].free, 2);
  await book('he');
  await book('xue');
  await assert.rejects(submit('lin', 'move', { ...choice(), revision: 2 }, ticket.id), code('full'));
  assert.equal(desk.ticket('lin', ticket.id).ticket.revision, 2);
  assert.equal(desk.ticket('lin', ticket.id).alternatives[0].start, '18:00');
});

test('旧票面无法覆盖停机；改约要同日、有资格并通过容量检查', async t => {
  const { desk, book, stop, submit } = await setup(t);
  const { ticket } = await book('lin');
  await stop();
  await assert.rejects(submit('lin', 'cancel', { revision: 1 }, ticket.id), error =>
    error.code === 'stale-ticket' && error.details.actual === 2);
  await assert.rejects(submit('lin', 'move', { ...choice('east'), revision: 2 }, ticket.id), code('access'));
  await assert.rejects(submit('lin', 'move', { ...choice(), day: '2026-12-10', revision: 2 }, ticket.id), code('move-date'));
  const result = await submit('lin', 'move', { ...choice('commons', '18:00'), revision: 2 }, ticket.id);
  assert.equal(result.ticket.id, ticket.id);
  assert.equal(result.ticket.revision, 3);
  assert.equal(result.ticket.status, 'booked');
  assert.equal(result.ticket.history[2].from.room, 'north');
  assert.equal(result.ticket.history[2].to.room, 'commons');
  assert.equal(desk.browse('lin', day).rooms[2].slots[1].free, 1);
});

test('取消后可以重新预约，旧预约的票号和办理记录仍保留', async t => {
  const { desk, book, submit } = await setup(t);
  await book('lin');
  const cancelled = await submit('lin', 'cancel', { revision: 1 }, 'T1');
  assert.equal(cancelled.ticket.status, 'cancelled');
  assert.equal(desk.browse('lin', day).rooms[0].slots[0].free, 2);
  assert.equal((await book('lin', choice('commons'))).ticket.id, 'T2');
  assert.deepEqual(desk.tickets('lin').map(item => [item.id, item.status]),
    [['T2', 'booked'], ['T1', 'cancelled']]);
});

test('晚发请求不会混淆正在使用的时段与过去时段', async t => {
  const { desk, book, stop, submit, setTime } = await setup(t);
  await book('lin');
  setTime('2026-12-09T09:00:00Z');
  await assert.rejects(stop(), code('past'));
  await assert.rejects(book('he'), code('past'));
  await assert.rejects(submit('lin', 'cancel', { revision: 1 }, 'T1'), code('past'));
  assert.equal(desk.ticket('lin', 'T1').ticket.status, 'booked');
  assert.equal(desk.browse('lin', day).rooms[0].slots[0].expired, true);
});

test('写入失败后保留原交易状态，重试完成同一请求', async t => {
  let fail = false;
  const { path, dir, desk } = await setup(t, async (file, state) => {
    if (fail) throw new Error('模拟无法落盘');
    await saveSnapshot(file, state);
  });
  const old = await readFile(path, 'utf8');
  const input = { request: 'retry-after-error', ...choice() };
  fail = true;
  await assert.rejects(desk.submit('lin', input, 'book'), /无法落盘/);
  assert.equal(await readFile(path, 'utf8'), old);
  assert.equal(desk.browse('lin', day).generation, 0);
  fail = false;
  assert.equal((await desk.submit('lin', input, 'book')).ticket.id, 'T1');
  assert.deepEqual(await readdir(dir), ['journal.json']);
});

test('档案恢复明确拒绝丢失的停机来源与损坏的票面', async t => {
  const { path, book, stop } = await setup(t);
  await book('lin');
  await stop();
  const correct = await readFile(path, 'utf8');
  const state = JSON.parse(correct);
  state.stops[0].affected = [];
  const damaged = JSON.stringify(state);
  await writeFile(path, damaged);
  await assert.rejects(Journal.open(path), /停机影响与预约历史不符/);
  assert.equal(await readFile(path, 'utf8'), damaged);
  state.stops[0].affected = ['T1'];
  state.tickets[0].start = '18:00';
  await writeFile(path, JSON.stringify(state));
  await assert.rejects(Journal.open(path), /预约票面与历史不符/);
  await writeFile(path, correct);
  assert.equal((await Journal.open(path)).read(value => value.generation), 2);
});

test('交班报告统计各单的已改约、撤销和再次受影响，保留原停机规模', async t => {
  const { desk, book, stop, submit, path, clock } = await setup(t);
  await book('lin');
  await book('he');
  await stop();
  await submit('lin', 'move', { ...choice('commons'), revision: 2 }, 'T1');
  await submit('he', 'cancel', { revision: 2 }, 'T2');
  await stop(['17:00'], 'commons');
  const report = desk.handoff(day);
  assert.deepEqual(report.totals, { booked: 0, displaced: 1, cancelled: 1 });
  assert.deepEqual(report.stoppages[0].outcomes, { pending: 0, rearranged: 0, cancelled: 1, displacedAgain: 1 });
  assert.deepEqual(report.stoppages[1].outcomes, { pending: 1, rearranged: 0, cancelled: 0, displacedAgain: 0 });
  assert.equal(report.stoppages[0].total, 2);
  assert.match(handoffText(report), /再次受影响/);
  assert.doesNotMatch(handoffText(report), /\blin\b|\bhe\b/);
  assert.deepEqual(new Desk(await Journal.open(path), clock).handoff(day), report);
});

test('过期停机请求仍可重放已受理回执，重复新办理不能改原记录', async t => {
  const { desk, book, setTime } = await setup(t);
  await book('lin');
  const input = { request: 'repeat-maintenance', room: 'north', day, starts: ['18:00', '17:00'], reason: '检修' };
  const original = await desk.submit('staff', input, 'stop');
  assert.equal(original.stop.id, 'M1');
  setTime('2026-12-10T11:00:00Z');
  const retry = await desk.submit('staff', { ...input, starts: ['17:00', '18:00'] }, 'stop');
  assert.equal(retry.replayed, true);
  assert.deepEqual(retry.stop, original.stop);
  await assert.rejects(desk.submit('staff', { ...input, reason: '改写说明' }, 'stop'), code('request-conflict'));
  assert.equal(desk.stops()[0].reason, '检修');
});
