import { conflict, denied, invalid, isFuture, readReason, readRevision, readServiceDay } from '../campus/roster.js';
import { readSubmission, serviceDates, studentOf, unknown } from '../campus/roster.js';
import { allowBooking, alternatives, bookingInput, inventory, stopInput } from './capacity.js';
import { handoff } from './handoff.js';
import {
  expireInvites, inviteSeats, joinWait, releaseWait, uninvite, waitOf, waitView, waitlistFor,
} from './waitlist.js';

function ticketOf(state, student, id) {
  const ticket = state.tickets.find(item => item.id === id && item.student === student);
  if (!ticket) throw unknown('ticket', '没有找到此预约');
  return ticket;
}

function stopOf(state, id) {
  const stop = state.stops.find(item => item.id === id);
  if (!stop) throw unknown('maintenance', '没有找到此停机单');
  return stop;
}

function history(ticket, type, time, data) {
  ticket.revision++;
  ticket.history.push({ revision: ticket.revision, type, time, ...data });
}

const position = item => ({ room: item.room, day: item.day, start: item.start });

function requireRevision(ticket, expected) {
  if (ticket.revision !== expected) {
    throw conflict('stale-ticket', '预约已更新，请重新查看', {
      ticket: ticket.id, actual: ticket.revision, expected,
    });
  }
}

function liveTicket(ticket, clock) {
  if (ticket.status === 'cancelled') throw conflict('cancelled', '预约已经取消');
  if (!isFuture(ticket.day, ticket.start, clock) && ticket.status === 'booked') {
    throw conflict('past', '预约时段已经开始');
  }
}

function waitForTicket(state, ticket) {
  const entry = state.waitlist.find(item => item.ticketId === ticket.id);
  return entry ? structuredClone(entry) : null;
}

export class Desk {
  constructor(journal, clock = () => new Date()) {
    this.journal = journal;
    this.clock = clock;
  }

  dates() {
    return serviceDates(this.clock);
  }

  #settle() {
    this.journal.refresh(state => expireInvites(state, this.clock));
  }

  browse(student, day) {
    const person = studentOf(student);
    readServiceDay(day, this.clock);
    this.#settle();
    return this.journal.read(state => ({
      student: person, day, generation: state.generation,
      rooms: inventory(state, person, day, this.clock),
      waitlist: waitlistFor(state, student, this.clock, day),
    }));
  }

  tickets(student) {
    studentOf(student);
    this.#settle();
    return this.journal.read(state => state.tickets
      .filter(ticket => ticket.student === student)
      .map(ticket => ({ ...ticket, wait: waitForTicket(state, ticket) }))
      .reverse());
  }

  ticket(student, id) {
    studentOf(student);
    this.#settle();
    return this.journal.read(state => {
      const ticket = ticketOf(state, student, id);
      return {
        ticket, alternatives: alternatives(state, ticket, this.clock),
        wait: waitForTicket(state, ticket),
      };
    });
  }

  waitlist(student) {
    studentOf(student);
    this.#settle();
    return this.journal.read(state => waitlistFor(state, student, this.clock));
  }

  handoff(day) {
    readServiceDay(day, this.clock);
    this.#settle();
    return this.journal.read(state => handoff(state, day, this.clock));
  }

  stops() {
    this.#settle();
    return this.journal.read(state => state.stops.slice().reverse());
  }

  async submit(actor, body, operation, target) {
    const request = readSubmission(body.request);
    const parameters = this.parameters(operation, body);
    const signature = JSON.stringify([operation, target, parameters]);
    const { replayed, previous } = await this.journal.transact(actor, request, signature,
      state => this.apply(state, actor, operation, target, parameters));
    if (previous.signature !== signature) {
      throw conflict('request-conflict', '同一操作编号已用于不同请求');
    }
    return { ...previous.result, generation: previous.generation, replayed };
  }

  parameters(operation, body) {
    switch (operation) {
      case 'book':
      case 'wait': return { choice: bookingInput(body) };
      case 'cancel': return { revision: readRevision(body.revision) };
      case 'move': return { revision: readRevision(body.revision), choice: bookingInput(body) };
      case 'confirm':
      case 'leave': return {};
      case 'stop': return { ...stopInput(body), reason: readReason(body.reason) };
      case 'reopen': return { reason: readReason(body.reason) };
      default: throw invalid('operation', '找不到此操作');
    }
  }

  apply(state, actor, operation, target, parameters) {
    const time = this.clock().toISOString();
    expireInvites(state, this.clock);
    if (operation === 'stop' || operation === 'reopen') {
      if (actor !== 'staff') throw denied('operator', '请使用运营入口');
      if (operation === 'stop') return this.#stop(state, parameters, time);
      return this.#reopen(state, target, parameters, time);
    }
    studentOf(actor);
    if (operation === 'book') {
      readServiceDay(parameters.choice.day, this.clock);
      return this.#book(state, actor, parameters.choice, time);
    }
    if (operation === 'wait') {
      readServiceDay(parameters.choice.day, this.clock);
      return { entry: waitView(state, joinWait(state, actor, parameters.choice, this.clock, time), this.clock) };
    }
    if (operation === 'confirm') return this.#confirm(state, actor, target, time);
    if (operation === 'leave') {
      const entry = waitOf(state, actor, target);
      if (entry.status === 'confirmed') throw conflict('wait-closed', '这条候补已经确认成票，无需退出');
      releaseWait(state, entry, 'left', 'withdrawn', this.clock().getTime(), this.clock);
      return { entry: waitView(state, entry, this.clock) };
    }
    const ticket = ticketOf(state, actor, target);
    requireRevision(ticket, parameters.revision);
    liveTicket(ticket, this.clock);
    if (operation === 'cancel') {
      ticket.status = 'cancelled';
      history(ticket, 'cancel', time, { at: position(ticket) });
      inviteSeats(state, ticket.room, ticket.day, ticket.start, this.clock, this.clock().getTime());
      return { ticket };
    }
    if (ticket.status !== 'displaced') throw conflict('move-state', '只调整受停机影响的预约');
    if (parameters.choice.day !== ticket.day) throw conflict('move-date', '请选择同一服务日的替代时段');
    allowBooking(state, actor, parameters.choice, this.clock, ticket.id);
    const from = position(ticket);
    Object.assign(ticket, parameters.choice, { status: 'booked' });
    history(ticket, 'move', time, { from, to: position(ticket) });
    inviteSeats(state, from.room, from.day, from.start, this.clock, this.clock().getTime());
    return { ticket };
  }

  #book(state, actor, choice, time) {
    const now = this.clock().getTime();
    allowBooking(state, actor, choice, this.clock);
    const own = state.waitlist.find(entry => entry.student === actor && entry.day === choice.day &&
      entry.room === choice.room && entry.start === choice.start && entry.status === 'invited' &&
      Date.parse(entry.expiresAt) > this.clock().getTime());
    const ticket = {
      id: 'T' + state.nextTicket++, student: actor, status: 'booked',
      revision: 0, history: [], ...choice,
    };
    history(ticket, 'book', time, { at: position(ticket) });
    state.tickets.push(ticket);
    if (own) {
      own.events.push({ type: 'confirm', time, ticket: ticket.id });
      own.status = 'confirmed';
      own.closedAt = time;
      own.reason = 'confirmed';
      own.ticketId = ticket.id;
    }
    for (const entry of state.waitlist) {
      if (entry.student !== actor || entry.day !== choice.day || entry.id === own?.id) continue;
      if (['waiting', 'invited'].includes(entry.status)) {
        releaseWait(state, entry, 'released', 'booked-elsewhere', now, this.clock);
      }
    }
    inviteSeats(state, choice.room, choice.day, choice.start, this.clock, now);
    return { ticket };
  }

  #confirm(state, actor, target, time) {
    const entry = waitOf(state, actor, target);
    if (entry.status === 'confirmed') {
      const existing = state.tickets.find(item => item.id === entry.ticketId);
      if (!existing) throw conflict('wait-closed', '这条候补确认已经办结');
      return { ticket: existing, entry: waitView(state, entry, this.clock), alreadyConfirmed: true };
    }
    const now = this.clock().getTime();
    if (entry.status === 'waiting') {
      const halted = state.stops.some(stop => !stop.ended && stop.room === entry.room &&
        stop.day === entry.day && stop.starts.includes(entry.start));
      if (halted) throw conflict('wait-closed', '该时段正在停机，恢复后会重新邀请', { entry: entry.id });
      inviteSeats(state, entry.room, entry.day, entry.start, this.clock, now);
      if (entry.status === 'waiting') throw conflict('wait-not-invited', '还未轮到，请等待候补邀请');
    }
    if (entry.status === 'expired' && entry.reason === 'timeout') {
      throw conflict('wait-expired', '确认时间已过，名额已转给下一位候补', { entry: entry.id });
    }
    if (entry.status === 'invited' && Date.parse(entry.expiresAt) <= now) {
      releaseWait(state, entry, 'expired', 'timeout', now, this.clock);
      throw conflict('wait-expired', '确认时间已过，名额已转给下一位候补', { entry: entry.id });
    }
    if (!['invited'].includes(entry.status)) {
      throw conflict('wait-closed', '这条候补记录已经办结', { entry: entry.id, status: entry.status });
    }
    allowBooking(state, actor, { room: entry.room, day: entry.day, start: entry.start }, this.clock);
    const ticket = {
      id: 'T' + state.nextTicket++, student: actor, status: 'booked', revision: 0, history: [],
      room: entry.room, day: entry.day, start: entry.start,
    };
    history(ticket, 'book', time, { at: position(ticket) });
    state.tickets.push(ticket);
    entry.events.push({ type: 'confirm', time, ticket: ticket.id });
    entry.status = 'confirmed';
    entry.closedAt = time;
    entry.reason = 'confirmed';
    entry.ticketId = ticket.id;
    for (const other of state.waitlist) {
      if (other.student !== actor || other.day !== entry.day || other.id === entry.id) continue;
      if (['waiting', 'invited'].includes(other.status)) {
        releaseWait(state, other, 'released', 'ticket-confirmed', now, this.clock);
      }
    }
    inviteSeats(state, entry.room, entry.day, entry.start, this.clock, now);
    return { ticket, entry: waitView(state, entry, this.clock) };
  }

  #stop(state, fields, time) {
    readServiceDay(fields.day, this.clock);
    const overlap = state.stops.find(item => !item.ended && item.room === fields.room &&
      item.day === fields.day && item.starts.some(start => fields.starts.includes(start)));
    if (overlap) throw conflict('stop-overlap', '已有停机单覆盖本次时段', { id: overlap.id });
    if (fields.starts.some(start => !isFuture(fields.day, start, this.clock))) {
      throw conflict('past', '只能对未开始的时段停机');
    }
    const stop = {
      id: 'M' + state.nextStop++, created: time, ended: null, resolution: null, affected: [],
      ...fields,
    };
    state.stops.push(stop);
    for (const ticket of state.tickets) {
      if (ticket.status !== 'booked' || ticket.room !== stop.room ||
          ticket.day !== stop.day || !stop.starts.includes(ticket.start)) continue;
      ticket.status = 'displaced';
      history(ticket, 'stop', time, { at: position(ticket), stop: stop.id, reason: stop.reason });
      stop.affected.push(ticket.id);
    }
    for (const entry of state.waitlist) {
      if (entry.status !== 'invited' || entry.room !== stop.room ||
          entry.day !== stop.day || !stop.starts.includes(entry.start)) continue;
      uninvite(state, entry, 'stopped', this.clock().getTime(), this.clock);
    }
    return { stop };
  }

  #reopen(state, target, fields, time) {
    const stop = stopOf(state, target);
    if (stop.ended) throw conflict('stop-ended', '停机单已经结束');
    stop.ended = time;
    stop.resolution = fields.reason;
    for (const start of stop.starts) {
      inviteSeats(state, stop.room, stop.day, start, this.clock, this.clock().getTime());
    }
    return { stop };
  }
}
