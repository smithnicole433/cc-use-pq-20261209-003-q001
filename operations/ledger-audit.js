import { canEnter, policy, roomOf, studentOf } from '../campus/roster.js';

const statuses = new Set(['booked', 'displaced', 'cancelled']);
const actions = new Set(['book', 'move', 'stop', 'cancel']);
const waitTypes = new Set(['join', 'invite', 'expire', 'release', 'withdraw', 'confirm', 'pause']);
const waitStatus = { join: 'waiting', invite: 'invited', expire: 'expired', release: 'released',
  withdraw: 'left', confirm: 'confirmed', pause: 'waiting' };
const positions = value => value && typeof value.room === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value.day) && policy.slots.some(slot => slot.start === value.start);
const indexOf = (id, prefix) => Number(id.slice(prefix.length));

function fail(message) {
  throw new Error(message);
}

function auditTicket(ticket, stopIndex) {
  if (!/^T[1-9]\d*$/.test(ticket.id) || !statuses.has(ticket.status) || !positions(ticket) ||
      !Array.isArray(ticket.history) || ticket.history.length === 0 ||
      ticket.history.length !== ticket.revision || ticket.history[0].type !== 'book') {
    fail('预约票历史不完整');
  }
  const person = studentOf(ticket.student);
  const place = roomOf(ticket.room);
  if (!canEnter(person, place)) fail('预约票设施与用户资格不符');
  let location;
  let status;
  for (const [index, event] of ticket.history.entries()) {
    if (!actions.has(event.type) || event.revision !== index + 1 ||
        typeof event.time !== 'string' || !Number.isFinite(Date.parse(event.time))) {
      fail('历史记录顺序无效');
    }
    if (event.type === 'book') {
      if (index !== 0 || !positions(event.at)) fail('历史中的原始预约无效');
      location = event.at;
      status = 'booked';
      continue;
    }
    if (status === 'cancelled') fail('已撤销预约仍有后续记录');
    if (event.type === 'move') {
      if (status !== 'displaced' || !sameLocation(location, event.from) ||
          !positions(event.to) || event.to.day !== location.day) fail('改约历史无效');
      location = event.to;
      status = 'booked';
    } else {
      if (!sameLocation(location, event.at)) fail('预约历史位置不连贯');
      if (event.type === 'stop') {
        const stop = stopIndex.get(event.stop);
        if (status !== 'booked' || !stop || location.room !== stop.room || location.day !== stop.day ||
            !stop.starts.includes(location.start) || !stop.affected.includes(ticket.id)) {
          fail('停机影响与预约历史不符');
        }
        status = 'displaced';
      } else {
        status = 'cancelled';
      }
    }
  }
  if (!sameLocation(ticket, location) || status !== ticket.status) fail('预约票面与历史不符');
}

function sameLocation(left, right) {
  return right && left.room === right.room && left.day === right.day && left.start === right.start;
}

function auditStop(stop) {
  if (!/^M[1-9]\d*$/.test(stop.id) || !roomsContain(stop.room) || !positions({ ...stop, start: stop.starts?.[0] }) ||
      !Array.isArray(stop.starts) || !stop.starts.every(start => policy.slots.some(slot => slot.start === start)) ||
      new Set(stop.starts).size !== stop.starts.length ||
      typeof stop.reason !== 'string' || !Number.isFinite(Date.parse(stop.created)) ||
      !Array.isArray(stop.affected) || new Set(stop.affected).size !== stop.affected.length) {
    fail('停机历史不完整');
  }
  if (stop.ended === null && stop.resolution !== null ||
      stop.ended !== null && (!Number.isFinite(Date.parse(stop.ended)) || typeof stop.resolution !== 'string')) {
    fail('停机单恢复记录无效');
  }
}

function roomsContain(id) {
  try {
    return Boolean(roomOf(id));
  } catch {
    return false;
  }
}

export function verifyState(state) {
  const stops = new Map();
  const unavailable = new Set();
  for (const stop of state.stops) {
    auditStop(stop);
    if (stops.has(stop.id) || indexOf(stop.id, 'M') >= state.nextStop) fail('停机单编号重复或倒退');
    stops.set(stop.id, stop);
    if (stop.ended !== null) continue;
    for (const start of stop.starts) {
      const key = [stop.room, stop.day, start].join('/');
      if (unavailable.has(key)) fail('有效停机单重叠');
      unavailable.add(key);
    }
  }

  const tickets = new Map();
  const seats = new Map();
  const daily = new Set();
  for (const ticket of state.tickets) {
    auditTicket(ticket, stops);
    if (tickets.has(ticket.id) || indexOf(ticket.id, 'T') >= state.nextTicket) fail('预约票编号重复或倒退');
    tickets.set(ticket.id, ticket);
    if (ticket.status !== 'cancelled') {
      const key = ticket.student + '/' + ticket.day;
      if (daily.has(key)) fail('同一日存在重复预约票');
      daily.add(key);
    }
    if (ticket.status !== 'booked') continue;
    const key = [ticket.room, ticket.day, ticket.start].join('/');
    const occupied = (seats.get(key) ?? 0) + 1;
    if (unavailable.has(key) || occupied > roomOf(ticket.room).machines) fail('时段占用超出容量');
    seats.set(key, occupied);
  }
  for (const stop of stops.values()) {
    for (const id of stop.affected) {
      const ticket = tickets.get(id);
      if (!ticket?.history.some(event => event.type === 'stop' && event.stop === stop.id)) {
        fail('停机单有未对应的受影响预约');
      }
    }
  }
  auditWaitlist(state, tickets);
}

function auditWaitlist(state, tickets) {
  const entries = new Map();
  const held = new Map();
  const studentDay = new Set();
  for (const entry of state.waitlist) {
    if (!/^W[1-9]\d*$/.test(entry.id) || indexOf(entry.id, 'W') >= state.nextWait ||
        !positions(entry) || !Array.isArray(entry.events) || !entry.events.length ||
        entry.events[0].type !== 'join' || !waitStatus[entry.events[0].type] ||
        entry.status !== waitStatus[entry.events.at(-1).type]) {
      fail('候补记录不完整');
    }
    if (entries.has(entry.id)) fail('候补编号重复或倒退');
    entries.set(entry.id, entry);
    let status;
    for (const [index, event] of entry.events.entries()) {
      if (!waitTypes.has(event.type) || typeof event.time !== 'string' ||
          !Number.isFinite(Date.parse(event.time))) fail('候补记录顺序无效');
      if (event.type === 'join') {
        if (index !== 0 || !positions(event.at)) fail('候补加入记录无效');
        status = 'waiting';
        continue;
      }
      if (status !== 'waiting' && status !== 'invited') fail('已办结候补仍有后续记录');
      if (event.type === 'invite') {
        if (status !== 'waiting' || !Number.isFinite(Date.parse(event.expiresAt)) ||
            Date.parse(event.expiresAt) <= Date.parse(event.time)) fail('候补邀请时间无效');
        status = 'invited';
      } else if (event.type === 'pause') {
        if (status !== 'invited') fail('候补暂停没有对应邀请');
        status = 'waiting';
      } else if (event.type === 'confirm') {
        if (status !== 'invited' || !tickets.has(event.ticket)) fail('候补确认没有对应票据');
        status = 'confirmed';
      } else {
        status = waitStatus[event.type];
      }
    }
    if (entry.status === 'confirmed' && entry.ticketId !== entry.events.at(-1).ticket) {
      fail('候补确认票面不符');
    }
    if (['waiting', 'invited'].includes(entry.status)) {
      const day = entry.student + '/' + entry.day;
      if (studentDay.has(day)) fail('同一日存在多条候补');
      studentDay.add(day);
      const ticket = state.tickets.find(item => item.student === entry.student && item.day === entry.day &&
        ['booked', 'displaced'].includes(item.status));
      if (ticket) fail('候补与有效预约同日并存');
    }
    if (entry.status === 'invited') {
      const key = [entry.room, entry.day, entry.start].join('/');
      const count = (held.get(key) ?? 0) + 1;
      const occupied = state.tickets.filter(item => item.status === 'booked' &&
        item.room === entry.room && item.day === entry.day && item.start === entry.start).length;
      if (occupied + count > roomOf(entry.room).machines) fail('候补邀请超出容量');
      held.set(key, count);
    }
  }
}
