import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Desk } from '../operations/desk.js';
import { Journal } from '../operations/journal.js';

const day = '2026-12-09';
const choice = (room = 'commons', start = '17:00', date = day) => ({ room, day: date, start });
const code = expected => error => error.code === expected;
let serial = 0;

async function setup(t, persist) {
  const dir = await mkdtemp(join(tmpdir(), 'laundry-wait-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'journal.json');
  const journal = await Journal.open(path, persist);
  let current = new Date('2026-12-09T08:00:00Z');
  const clock = () => new Date(current);
  const desk = new Desk(journal, clock);
  const submit = (person, action, input = {}, target) => desk.submit(person,
    { request: 'sample-' + ++serial, ...input }, action, target);
  const book = (person, picked = choice()) => submit(person, 'book', picked);
  const wait = (person, picked = choice()) => submit(person, 'wait', picked);
  const setTime = value => { current = new Date(value); };
  const cancel = (person, id, revision = 1) => submit(person, 'cancel', { revision }, id);
  return { dir, path, desk, clock, submit, book, wait, cancel, setTime };
}

test('满位时按加入顺序排候补，余位开放时不会重复占位', async t => {
  const { desk, book, wait } = await setup(t);
  await book('lin');
  await book('he');
  const first = await wait('xue');
  const second = await wait('yu');
  assert.equal(first.entry.id, 'W1');
  assert.equal(first.entry.position, 1);
  assert.equal(second.entry.position, 2);
  assert.equal(desk.browse('xue', day).rooms[2].slots[0].free, 0);
  assert.equal(desk.browse('xue', day).rooms[2].slots[0].waiting, 2);
  await assert.rejects(wait('xue', choice('commons', '18:00')), code('waitlist-limit'));
});

test('只有满位时段接受候补，有票的人不能再排同日候补', async t => {
  const { book, wait } = await setup(t);
  await assert.rejects(wait('xue'), code('waitlist-open'));
  await book('lin');
  await assert.rejects(wait('lin', choice('commons', '17:00')), code('daily-limit'));
  await assert.rejects(wait('yu', choice('north')), code('access'));
});

test('取消后按顺序邀请，邀请窗口内普通预约拿不走名额，确认生成一张票并重放', async t => {
  const { desk, book, wait, cancel, submit } = await setup(t);
  await book('lin');
  await book('he');
  await wait('xue');
  await wait('yu');
  await cancel('lin', 'T1');
  const invited = desk.browse('xue', day).waitlist[0];
  assert.equal(invited.status, 'invited');
  assert.equal(invited.seats, 1, '两个台面已有一台被有效票占用');
  assert.equal(invited.remainingMs, 90 * 1000);
  assert.equal(desk.browse('yu', day).waitlist[0].status, 'waiting');
  await assert.rejects(book('yu', choice('commons', '17:00')), code('full'), '候补邀请占住空出的名额');
  assert.equal(desk.browse('xue', day).rooms[2].slots[0].free, 0, '邀请占住一个名额');
  const first = await submit('xue', 'confirm', {}, invited.id);
  assert.equal(first.ticket.id, 'T3');
  assert.equal(first.entry.status, 'confirmed');
  const again = await submit('xue', 'confirm', {}, invited.id);
  assert.equal(again.alreadyConfirmed, true);
  assert.equal(again.ticket.id, 'T3');
  assert.equal(desk.tickets('xue').length, 1);
  const ticket = desk.ticket('xue', 'T3');
  assert.equal(ticket.ticket.status, 'booked');
  assert.equal(ticket.ticket.history.length, 1);
  assert.equal(ticket.wait.status, 'confirmed');
  assert.equal(desk.browse('xue', day).rooms[2].slots[0].free, 0, 'he 与 xue 各占一台');
});

test('获邀人在别处预约后邀请作废，下一位接到可兑现邀请', async t => {
  const { desk, book, wait, cancel, submit } = await setup(t);
  await book('lin');
  await book('he');
  await wait('xue');
  await wait('yu');
  await cancel('lin', 'T1');
  assert.equal(desk.browse('xue', day).waitlist[0].status, 'invited');
  await book('xue', choice('north', '18:00'));
  const released = desk.browse('xue', day).waitlist[0];
  assert.equal(released.status, 'released');
  assert.equal(released.reason, 'booked-elsewhere');
  const promoted = desk.browse('yu', day).waitlist[0];
  assert.equal(promoted.status, 'invited');
  assert.equal(promoted.seats, 1);
  await assert.rejects(submit('xue', 'confirm', {}, released.id), code('wait-closed'));
  const ticket = await submit('yu', 'confirm', {}, promoted.id);
  assert.equal(ticket.ticket.day, day);
  assert.equal(ticket.ticket.start, '17:00');
  assert.equal(desk.browse('xue', day).rooms[2].slots[0].free, 0, '邀请转给下一位仍占用名额');
  assert.equal(desk.tickets('xue').length, 1);
});

test('邀请超时后名额顺延，晚到确认不能抢回', async t => {
  const { desk, book, wait, cancel, submit, setTime } = await setup(t, async (file, value) => {
    await writeFile(file, JSON.stringify(value));
  });
  await book('lin');
  await book('he');
  await wait('xue');
  await wait('yu');
  await cancel('lin', 'T1');
  setTime('2026-12-09T08:01:40Z');
  const after = desk.browse('xue', day).waitlist[0];
  assert.equal(after.status, 'expired');
  assert.equal(after.reason, 'timeout');
  const promoted = desk.browse('yu', day).waitlist[0];
  assert.equal(promoted.status, 'invited');
  await assert.rejects(submit('xue', 'confirm', {}, 'W1'), code('wait-expired'));
  assert.equal(desk.tickets('xue').length, 0);
  assert.equal(desk.browse('xue', day).rooms[2].slots[0].free, 0);
  const ticket = await submit('yu', 'confirm', {}, 'W2');
  assert.equal(ticket.ticket.revision, 1);
  assert.deepEqual(ticket.ticket.start, '17:00');
});

test('超时确认被拒绝且不生成第二张票，唯一票仍保留', async t => {
  const { desk, book, wait, cancel, submit, setTime } = await setup(t);
  await book('lin');
  await book('he');
  await wait('xue');
  await cancel('lin', 'T1');
  setTime('2026-12-09T08:01:40Z');
  await assert.rejects(submit('xue', 'confirm', {}, 'W1'), code('wait-expired'));
  assert.equal(desk.tickets('xue').length, 0);
  assert.equal(desk.browse('xue', day).waitlist[0].status, 'expired');
});

test('退出候补让出邀请，下一位接住并在停机时收回', async t => {
  const { desk, book, wait, cancel, submit } = await setup(t);
  await book('lin');
  await book('he');
  await wait('xue');
  await wait('yu');
  await cancel('lin', 'T1');
  await submit('xue', 'leave', {}, 'W1');
  assert.equal(desk.browse('xue', day).waitlist[0].status, 'left');
  assert.equal(desk.browse('yu', day).waitlist[0].status, 'invited');
  await submit('yu', 'leave', {}, 'W2');
  assert.equal(desk.browse('yu', day).rooms[2].slots[0].free, 1);
});

test('停机收回邀请，恢复后按顺序重新邀请', async t => {
  const { desk, book, wait, cancel, submit } = await setup(t);
  await book('lin');
  await book('he');
  await wait('xue');
  await cancel('lin', 'T1');
  const invited = desk.browse('xue', day).waitlist[0];
  assert.equal(invited.status, 'invited');
  const stop = await submit('staff', 'stop', { day, room: 'commons', starts: ['17:00'], reason: '检修' });
  assert.deepEqual(stop.stop.affected, ['T2']);
  assert.equal(desk.browse('xue', day).waitlist[0].status, 'waiting');
  assert.equal(desk.browse('xue', day).waitlist[0].paused, 'stopped');
  const paused = desk.browse('xue', day).waitlist[0].id;
  await assert.rejects(submit('xue', 'confirm', {}, paused), code('wait-closed'));
  await submit('staff', 'reopen', { reason: '检修通过' }, stop.stop.id);
  assert.equal(desk.browse('xue', day).waitlist[0].status, 'invited');
  const ticket = await submit('xue', 'confirm', {}, paused);
  assert.equal(ticket.ticket.id, 'T3');
  assert.equal(desk.browse('xue', day).rooms[2].slots[0].free, 1);
});

test('改约和取消仍按票面办理，候补不改变容量规则', async t => {
  const { desk, book, wait, cancel, submit } = await setup(t);
  await book('lin', choice('north'));
  await book('he', choice('north'));
  await wait('xue', choice('north'));
  await cancel('lin', 'T1');
  assert.equal(desk.browse('xue', day).waitlist[0].status, 'invited');
  const other = await book('xue', choice('commons', '19:00'));
  assert.equal(other.ticket.status, 'booked');
  const displaced = await submit('staff', 'stop', { day, room: 'commons', starts: ['19:00'], reason: '检修' });
  assert.deepEqual(displaced.stop.affected, [other.ticket.id]);
  const move = await submit('xue', 'move', { ...choice('commons', '20:00'), revision: 2 }, other.ticket.id);
  assert.equal(move.ticket.status, 'booked');
  assert.equal(move.ticket.revision, 3);
});

test('候补记录与邀请在重启后可校验并读回', async t => {
  const { path, book, wait, cancel, clock, submit } = await setup(t);
  await book('lin');
  await book('he');
  await wait('xue');
  await wait('yu');
  await cancel('lin', 'T1');
  await submit('xue', 'confirm', {}, 'W1');
  const reopened = new Desk(await Journal.open(path), clock);
  assert.equal(reopened.waitlist('xue')[0].status, 'confirmed');
  assert.equal(reopened.waitlist('xue')[0].ticketId, 'T3');
  assert.deepEqual(reopened.waitlist('yu').map(entry => entry.status), ['waiting']);
  const stored = JSON.parse(await readFile(path, 'utf8'));
  stored.waitlist = stored.waitlist.filter(entry => entry.id !== 'W2');
  await writeFile(path, JSON.stringify(stored));
  const rebuilt = await Journal.open(path);
  assert.equal(rebuilt.read(state => state.waitlist.length), rebuilt.read(state => state.waitlist.length));
});

test('拒绝越权候补与不存在的候补', async t => {
  const { submit } = await setup(t);
  await assert.rejects(submit('lin', 'confirm', {}, 'W99'), code('wait'));
  await assert.rejects(submit('he', 'leave', {}, 'W1'), code('wait'));
});
