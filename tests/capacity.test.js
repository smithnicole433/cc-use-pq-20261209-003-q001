import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canEnter, isFuture, readDate, readServiceDay, readSlot, roomOf, serviceDates, studentOf } from '../campus/roster.js';
import { allowBooking, alternatives, bookingInput, findReservation, inventory, schedule, stopInput } from '../operations/capacity.js';

const clock = () => new Date('2026-12-09T08:00:00.000Z');
const day = '2026-12-09';
const alternativeDay = '2026-12-10';
const state = () => ({ tickets: [], stops: [] });
const selection = (room = 'north', start = '17:00', date = day) => ({ room, day: date, start });
const ticket = (id, student, status, picked = selection()) => ({ id, student, status, ...picked });
const stop = (room, starts, ended = null, date = day) => ({ room, day: date, starts, ended });
const reason = code => error => error.code === code;

test('服务日使用校园时区，日期窗口正确跨过月末及年末', () => {
  const beforeMidnight = () => new Date('2026-12-31T15:59:59Z');
  const afterMidnight = () => new Date('2026-12-31T16:00:00Z');
  const today = serviceDates(beforeMidnight);
  const next = serviceDates(afterMidnight);
  assert.equal(today[0], '2026-12-31');
  assert.equal(next[0], '2027-01-01');
  assert.equal(today.length, 14);
  assert.equal(today.at(-1), '2027-01-13');
  assert.throws(() => readServiceDay('2027-01-14', beforeMidnight), reason('date'));
  assert.equal(readServiceDay('2027-01-14', afterMidnight), '2027-01-14');
});

test('日期和时段定位使用严格的日历与规则', () => {
  assert.equal(readDate('2028-02-29'), '2028-02-29');
  assert.throws(() => readDate('2026-02-29'), reason('date'));
  assert.throws(() => readDate('2026-12-9'), reason('date'));
  assert.throws(() => readDate(null), reason('date'));
  assert.throws(() => readSlot('17:30'), reason('slot'));
  assert.throws(() => readSlot(17), reason('slot'));
  assert.equal(readSlot('17:00'), '17:00');
});

test('时段到点即不可用，亚秒前仍可使用', () => {
  const onTime = () => new Date('2026-12-09T09:00:00.000Z');
  const before = () => new Date('2026-12-09T08:59:59.999Z');
  assert.equal(isFuture(day, '17:00', before), true);
  assert.equal(isFuture(day, '17:00', onTime), false);
  assert.equal(isFuture(day, '18:00', onTime), true);
  assert.deepEqual(schedule(state(), roomOf('north'), day, onTime).slice(0, 2).map(slot => [slot.expired, slot.free]),
    [[true, 0], [false, 2]]);
});

test('东苑和北苑互斥，活动中心同时开放', () => {
  const lin = studentOf('lin');
  const yu = studentOf('yu');
  assert.equal(canEnter(lin, roomOf('north')), true);
  assert.equal(canEnter(lin, roomOf('east')), false);
  assert.equal(canEnter(yu, roomOf('north')), false);
  assert.equal(canEnter(yu, roomOf('east')), true);
  assert.ok([lin, yu].every(person => canEnter(person, roomOf('commons'))));
  assert.throws(() => studentOf('none'), reason('student'));
  assert.throws(() => roomOf('none'), reason('room'));
});

test('余位只由本设施、本日、有效的票扣减', () => {
  const data = state();
  data.tickets.push(
    ticket('T1', 'lin', 'booked'),
    ticket('T2', 'he', 'cancelled'),
    ticket('T3', 'xue', 'displaced'),
    ticket('T4', 'yu', 'booked', selection('east')),
    ticket('T5', 'he', 'booked', selection('north', '17:00', alternativeDay)),
  );
  const layout = schedule(data, roomOf('north'), day, clock);
  assert.equal(layout[0].capacity, 2);
  assert.equal(layout[0].free, 1);
  assert.equal(layout[1].free, 2);
  assert.equal(schedule(data, roomOf('east'), day, clock)[0].free, 2);
  assert.equal(schedule(data, roomOf('north'), alternativeDay, clock)[0].free, 1);
});

test('停机只覆盖登记时段且结束后不扣减容量', () => {
  const data = state();
  data.stops.push(stop('north', ['17:00', '19:00']), stop('north', ['18:00'], 'done'));
  data.stops.push(stop('north', ['20:00'], null, alternativeDay), stop('east', ['20:00']));
  const north = schedule(data, roomOf('north'), day, clock);
  assert.deepEqual(north.map(item => [item.start, item.stopped, item.free]), [
    ['17:00', true, 0], ['18:00', false, 2], ['19:00', true, 0], ['20:00', false, 2],
  ]);
  assert.equal(schedule(data, roomOf('east'), day, clock).at(-1).stopped, true);
  assert.equal(schedule(data, roomOf('north'), alternativeDay, clock).at(-1).stopped, true);
});

test('余位目录保留有余位但无资格的地点，办理时独立拒绝', () => {
  const data = state();
  const view = inventory(data, studentOf('lin'), day, clock);
  assert.deepEqual(view.map(item => [item.id, item.eligible]), [
    ['north', true], ['east', false], ['commons', true],
  ]);
  assert.equal(view[1].slots[0].free, 3);
  assert.doesNotThrow(() => allowBooking(data, 'lin', selection('commons'), clock));
  assert.throws(() => allowBooking(data, 'lin', selection('east'), clock), reason('access'));
});

test('待安置票仍占用当日资格，但允许持原票改约', () => {
  const data = state();
  const displaced = ticket('T1', 'lin', 'displaced');
  data.tickets.push(displaced);
  assert.deepEqual(findReservation(data, 'lin', day), displaced);
  assert.equal(findReservation(data, 'lin', day, 'T1'), undefined);
  assert.throws(() => allowBooking(data, 'lin', selection('commons'), clock), reason('daily-limit'));
  assert.doesNotThrow(() => allowBooking(data, 'lin', selection('commons'), clock, 'T1'));
  assert.doesNotThrow(() => allowBooking(data, 'lin', selection('north', '18:00', alternativeDay), clock));
  displaced.status = 'cancelled';
  assert.doesNotThrow(() => allowBooking(data, 'lin', selection('commons'), clock));
});

test('替代方案只列有资格及仍可预约的组合，优先原设施', () => {
  const data = state();
  const displaced = ticket('T3', 'lin', 'displaced');
  data.tickets.push(displaced, ticket('T1', 'he', 'booked', selection('commons')),
    ticket('T2', 'xue', 'booked', selection('commons')));
  data.stops.push(stop('north', ['17:00', '19:00']));
  const result = alternatives(data, displaced, clock);
  assert.deepEqual(result.map(item => [item.room, item.start, item.sameRoom]), [
    ['north', '18:00', true], ['north', '20:00', true],
    ['commons', '18:00', false], ['commons', '19:00', false], ['commons', '20:00', false],
  ]);
  assert.ok(result.every(item => item.day === day && item.free > 0));
  assert.deepEqual(alternatives(data, { ...displaced, status: 'cancelled' }, clock), []);
});

test('满位和停机提供不同的业务拒绝', () => {
  const data = state();
  data.tickets.push(ticket('T1', 'lin', 'booked'), ticket('T2', 'he', 'booked'));
  assert.throws(() => allowBooking(data, 'xue', selection(), clock), reason('full'));
  data.stops.push(stop('north', ['18:00']));
  assert.throws(() => allowBooking(data, 'xue', selection('north', '18:00'), clock), reason('stopped'));
  assert.doesNotThrow(() => allowBooking(data, 'xue', selection('commons'), clock));
});

test('预约和停机静态输入规范化，日期窗口在事务中另行判断', () => {
  assert.deepEqual(bookingInput({ ...selection(), surplus: true }), selection());
  assert.deepEqual(stopInput({ room: 'north', day, starts: ['19:00', '17:00'] }),
    { room: 'north', day, starts: ['17:00', '19:00'] });
  assert.throws(() => stopInput({ room: 'north', day, starts: ['17:00', '17:00'] }), reason('stop-range'));
  assert.throws(() => stopInput({ room: 'north', day, starts: [] }), reason('stop-range'));
  assert.throws(() => stopInput({ room: 'north', day, starts: ['09:00'] }), reason('slot'));
  assert.throws(() => bookingInput(selection('north', '17:00', 'wrong')), reason('date'));
});
