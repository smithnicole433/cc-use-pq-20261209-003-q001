import { canEnter, isFuture, policy, readDate, readSlot, roomOf, rooms, studentOf } from '../campus/roster.js';
import { conflict, denied, invalid } from '../campus/roster.js';

export function bookedCount(state, room, day, start) {
  let count = 0;
  for (const ticket of state.tickets) {
    if (ticket.room !== room || ticket.day !== day || ticket.start !== start || ticket.status !== 'booked') continue;
    count++;
  }
  return count;
}

export function holds(state, room, day, start, clock) {
  const now = clock().getTime();
  let count = 0;
  for (const entry of state.waitlist ?? []) {
    if (entry.room !== room || entry.day !== day || entry.start !== start || entry.status !== 'invited') continue;
    if (Date.parse(entry.expiresAt) > now) count++;
  }
  return count;
}

export function freeSeats(state, room, day, start, clock) {
  const place = roomOf(room);
  return Math.max(0, place.machines - bookedCount(state, room, day, start) - holds(state, room, day, start, clock));
}

export function schedule(state, room, day, clock) {
  const activeStops = state.stops.filter(stop => stop.room === room.id && stop.day === day && !stop.ended);
  return policy.slots.map(slot => {
    const stop = activeStops.find(item => item.starts.includes(slot.start));
    const expired = !isFuture(day, slot.start, clock);
    const blocked = stop || expired;
    const free = blocked ? 0 : freeSeats(state, room.id, day, slot.start, clock);
    return {
      ...slot,
      free,
      stopped: Boolean(stop),
      expired,
      waiting: (state.waitlist ?? []).filter(entry => entry.room === room.id && entry.day === day &&
        entry.start === slot.start && entry.status === 'waiting').length,
      capacity: room.machines,
    };
  });
}

export function inventory(state, student, day, clock) {
  return rooms.map(room => ({
    ...room, eligible: canEnter(student, room),
    slots: schedule(state, room, day, clock),
  }));
}

export function bookingInput(body) {
  const room = roomOf(body.room);
  const day = readDate(body.day);
  const start = readSlot(body.start);
  return { room: room.id, day, start };
}

export function findReservation(state, student, day, except) {
  return state.tickets.find(ticket => ticket.student === student && ticket.day === day &&
    ticket.id !== except && ['booked', 'displaced'].includes(ticket.status));
}

export function allowBooking(state, student, choice, clock, except) {
  const room = roomOf(choice.room);
  const person = studentOf(student);
  if (!canEnter(person, room)) throw denied('access', '你的宿舍没有此洗衣间的预约资格');
  const slot = schedule(state, room, choice.day, clock).find(item => item.start === choice.start);
  if (!slot || slot.expired) throw conflict('past', '预约时段已经开始');
  if (slot.stopped) throw conflict('stopped', '该时段正在停机');
  if (findReservation(state, student, choice.day, except)) {
    throw conflict('daily-limit', '该服务日已有未办结的预约');
  }
  const own = (state.waitlist ?? []).find(entry => entry.student === student && entry.day === choice.day &&
    entry.room === choice.room && entry.start === choice.start && entry.status === 'invited' &&
    Date.parse(entry.expiresAt) > clock().getTime());
  const reserved = holds(state, choice.room, choice.day, choice.start, clock) - (own ? 1 : 0);
  if (room.machines - bookedCount(state, choice.room, choice.day, choice.start) - reserved < 1) {
    throw conflict('full', '该时段已无余位');
  }
}

export function alternatives(state, ticket, clock) {
  if (ticket.status !== 'displaced') return [];
  return inventory(state, studentOf(ticket.student), ticket.day, clock)
    .filter(room => room.eligible)
    .flatMap(room => room.slots.filter(slot => slot.free > 0).map(slot => ({
      room: room.id,
      name: room.name,
      day: ticket.day,
      start: slot.start,
      free: slot.free,
      sameRoom: room.id === ticket.room,
    })))
    .sort((left, right) => Number(right.sameRoom) - Number(left.sameRoom) ||
      left.start.localeCompare(right.start) || left.room.localeCompare(right.room));
}

export function stopInput(body) {
  const room = roomOf(body.room);
  const day = readDate(body.day);
  if (!Array.isArray(body.starts) || !body.starts.length || body.starts.length > policy.slots.length) {
    throw invalid('stop-range', '请至少选择一个停机时段');
  }
  const starts = [...new Set(body.starts.map(readSlot))].sort();
  if (starts.length !== body.starts.length) throw invalid('stop-range', '停机时段有重复');
  return { room: room.id, day, starts };
}
