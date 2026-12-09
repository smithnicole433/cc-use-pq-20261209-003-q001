import { canEnter, isFuture, policy, readDate, readSlot, roomOf, rooms, studentOf } from '../campus/roster.js';
import { conflict, denied, invalid } from '../campus/roster.js';

export function schedule(state, room, day, clock) {
  const activeStops = state.stops.filter(stop => stop.room === room.id && stop.day === day && !stop.ended);
  const used = new Map();
  for (const ticket of state.tickets) {
    if (ticket.room !== room.id || ticket.day !== day || ticket.status !== 'booked') continue;
    used.set(ticket.start, (used.get(ticket.start) ?? 0) + 1);
  }
  return policy.slots.map(slot => {
    const stop = activeStops.find(item => item.starts.includes(slot.start));
    const expired = !isFuture(day, slot.start, clock);
    const occupied = used.get(slot.start) ?? 0;
    return {
      ...slot,
      free: stop || expired ? 0 : Math.max(0, room.machines - occupied),
      stopped: Boolean(stop),
      expired,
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
  if (slot.free < 1) throw conflict('full', '该时段已无余位');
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
