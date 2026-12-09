import { canEnter, conflict, denied, isFuture, policy, roomOf, studentOf, unknown } from '../campus/roster.js';
import { bookedCount, findReservation, holds } from './capacity.js';

const active = new Set(['waiting', 'invited']);
const iso = time => new Date(time).toISOString();

export function waitOf(state, student, id) {
  const entry = state.waitlist.find(item => item.id === id && item.student === student);
  if (!entry) throw unknown('wait', '没有找到这条候补记录');
  return entry;
}

function pendingWait(state, student, day) {
  return state.waitlist.find(entry => entry.student === student && entry.day === day &&
    active.has(entry.status));
}

function earlier(left, right) {
  return left.joinedAt < right.joinedAt ||
    (left.joinedAt === right.joinedAt && Number(left.id.slice(1)) < Number(right.id.slice(1)));
}

function waitPosition(state, entry) {
  return state.waitlist.filter(other => other.room === entry.room && other.day === entry.day &&
    other.start === entry.start && other.status === 'waiting' && earlier(other, entry)).length + 1;
}

function record(entry, type, time, extra = {}) {
  entry.events.push({ type, time: iso(time), ...extra });
}

function invite(entry, time) {
  entry.status = 'invited';
  entry.paused = null;
  entry.reason = null;
  entry.invitedAt = iso(time);
  entry.expiresAt = iso(time + policy.inviteSeconds * 1000);
  record(entry, 'invite', time, { expiresAt: entry.expiresAt });
}

function close(entry, status, type, time, reason) {
  entry.status = status;
  entry.closedAt = iso(time);
  entry.reason = reason;
  record(entry, type, time, { reason });
}

function stillOffered(state, entry, clock) {
  let person;
  try {
    person = studentOf(entry.student);
  } catch {
    return false;
  }
  if (!canEnter(person, roomOf(entry.room))) return false;
  if (findReservation(state, entry.student, entry.day)) return false;
  if (!isFuture(entry.day, entry.start, clock)) return false;
  if (state.stops.some(stop => !stop.ended && stop.room === entry.room && stop.day === entry.day &&
      stop.starts.includes(entry.start))) return false;
  return bookedCount(state, entry.room, entry.day, entry.start) < roomOf(entry.room).machines;
}

function inviteCandidate(state, room, day, start, clock, time, skip) {
  return state.waitlist
    .filter(entry => entry.room === room && entry.day === day && entry.start === start &&
      entry.status === 'waiting' && !skip.includes(entry.id) && stillOffered(state, entry, clock))
    .sort((left, right) => earlier(left, right) ? -1 : 1)[0];
}

export function inviteSeats(state, room, day, start, clock, time = clock().getTime(), skip = []) {
  for (let guard = 0; guard < 10000; guard++) {
    const seats = roomOf(room).machines - bookedCount(state, room, day, start) -
      holds(state, room, day, start, () => new Date(time));
    if (seats < 1) return;
    const candidate = inviteCandidate(state, room, day, start, clock, time, skip);
    if (!candidate) return;
    invite(candidate, time);
    skip = [...skip, candidate.id];
  }
}

export function expireInvites(state, clock) {
  const now = clock().getTime();
  let changed = false;
  for (const entry of state.waitlist) {
    if (entry.status !== 'invited' || Date.parse(entry.expiresAt) > now) continue;
    close(entry, 'expired', 'expire', now, 'timeout');
    inviteSeats(state, entry.room, entry.day, entry.start, clock, now);
    changed = true;
  }
  return changed;
}

export function uninvite(state, entry, reason, time, clock) {
  if (entry.status !== 'invited') return false;
  entry.status = 'waiting';
  entry.invitedAt = null;
  entry.expiresAt = null;
  entry.paused = reason;
  entry.reason = reason;
  record(entry, 'pause', time, { reason });
  inviteSeats(state, entry.room, entry.day, entry.start, clock, time, [entry.id]);
  return true;
}

export function releaseWait(state, entry, status, reason, time, clock) {
  if (!active.has(entry.status)) return false;
  close(entry, status, status === 'released' ? 'release' : status === 'left' ? 'withdraw' : 'expire',
    time, reason);
  inviteSeats(state, entry.room, entry.day, entry.start, clock, time, [entry.id]);
  return true;
}

export function joinWait(state, student, choice, clock, time) {
  const person = studentOf(student);
  const room = roomOf(choice.room);
  if (!canEnter(person, room)) throw denied('access', '你的宿舍没有此洗衣间的预约资格');
  if (!isFuture(choice.day, choice.start, clock)) throw conflict('past', '预约时段已经开始');
  if (state.stops.some(stop => !stop.ended && stop.room === room.id && stop.day === choice.day &&
      stop.starts.includes(choice.start))) throw conflict('stopped', '该时段正在停机');
  if (findReservation(state, student, choice.day)) {
    throw conflict('daily-limit', '该服务日已有未办结的预约');
  }
  if (pendingWait(state, student, choice.day)) {
    throw conflict('waitlist-limit', '该服务日已经有一条候补记录');
  }
  const seats = room.machines - bookedCount(state, room.id, choice.day, choice.start) -
    holds(state, room.id, choice.day, choice.start, clock);
  if (seats > 0) throw conflict('waitlist-open', '当前时段仍有余位，请直接预约');
  const entry = {
    id: 'W' + state.nextWait++, student, room: room.id, day: choice.day, start: choice.start,
    joinedAt: iso(time), status: 'waiting', invitedAt: null, expiresAt: null,
    closedAt: null, ticketId: null, reason: null, events: [],
  };
  record(entry, 'join', time, { at: { room: room.id, day: choice.day, start: choice.start } });
  state.waitlist.push(entry);
  return entry;
}

export function waitView(state, entry, clock) {
  const view = structuredClone(entry);
  if (entry.status === 'waiting') view.position = waitPosition(state, entry);
  if (entry.status === 'invited') {
    view.remainingMs = Math.max(0, Date.parse(entry.expiresAt) - clock().getTime());
    view.seats = roomOf(entry.room).machines - bookedCount(state, entry.room, entry.day, entry.start);
  }
  return view;
}

export function waitlistFor(state, student, clock, day = null) {
  return state.waitlist
    .filter(entry => entry.student === student && (day === null || entry.day === day))
    .map(entry => waitView(state, entry, clock))
    .sort((left, right) => earlier(left, right) ? 1 : -1);
}
