import { conflict, denied, invalid, isFuture, readReason, readRevision, readServiceDay } from '../campus/roster.js';
import { readSubmission, serviceDates, studentOf, unknown } from '../campus/roster.js';
import { handoff } from './handoff.js';
import { allowBooking, alternatives, bookingInput, inventory, stopInput } from './capacity.js';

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

export class Desk {
  constructor(journal, clock = () => new Date()) {
    this.journal = journal;
    this.clock = clock;
  }

  dates() {
    return serviceDates(this.clock);
  }

  browse(student, day) {
    const person = studentOf(student);
    readServiceDay(day, this.clock);
    return this.journal.read(state => ({
      student: person, day, generation: state.generation,
      rooms: inventory(state, person, day, this.clock),
    }));
  }

  tickets(student) {
    studentOf(student);
    return this.journal.read(state => state.tickets.filter(ticket => ticket.student === student).reverse());
  }

  ticket(student, id) {
    studentOf(student);
    return this.journal.read(state => {
      const ticket = ticketOf(state, student, id);
      return { ticket, alternatives: alternatives(state, ticket, this.clock) };
    });
  }

  handoff(day) {
    readServiceDay(day, this.clock);
    return this.journal.read(state => handoff(state, day, this.clock));
  }

  stops() {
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
      case 'book': return { choice: bookingInput(body) };
      case 'cancel': return { revision: readRevision(body.revision) };
      case 'move': return { revision: readRevision(body.revision), choice: bookingInput(body) };
      case 'stop': return { ...stopInput(body), reason: readReason(body.reason) };
      case 'reopen': return { reason: readReason(body.reason) };
      default: throw invalid('operation', '找不到此操作');
    }
  }

  apply(state, actor, operation, target, parameters) {
    const time = this.clock().toISOString();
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
    const ticket = ticketOf(state, actor, target);
    requireRevision(ticket, parameters.revision);
    liveTicket(ticket, this.clock);
    if (operation === 'cancel') {
      ticket.status = 'cancelled';
      history(ticket, 'cancel', time, { at: position(ticket) });
      return { ticket };
    }
    if (ticket.status !== 'displaced') throw conflict('move-state', '只调整受停机影响的预约');
    if (parameters.choice.day !== ticket.day) throw conflict('move-date', '请选择同一服务日的替代时段');
    allowBooking(state, actor, parameters.choice, this.clock, ticket.id);
    const from = position(ticket);
    Object.assign(ticket, parameters.choice, { status: 'booked' });
    history(ticket, 'move', time, { from, to: position(ticket) });
    return { ticket };
  }

  #book(state, actor, choice, time) {
    allowBooking(state, actor, choice, this.clock);
    const ticket = {
      id: 'T' + state.nextTicket++, student: actor, status: 'booked',
      revision: 0, history: [], ...choice,
    };
    history(ticket, 'book', time, { at: position(ticket) });
    state.tickets.push(ticket);
    return { ticket };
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
    for (const ticket of state.tickets) {
      if (ticket.status !== 'booked' || ticket.room !== stop.room ||
          ticket.day !== stop.day || !stop.starts.includes(ticket.start)) continue;
      ticket.status = 'displaced';
      history(ticket, 'stop', time, { at: position(ticket), stop: stop.id, reason: stop.reason });
      stop.affected.push(ticket.id);
    }
    state.stops.push(stop);
    return { stop };
  }

  #reopen(state, target, fields, time) {
    const stop = stopOf(state, target);
    if (stop.ended) throw conflict('stop-ended', '停机单已经结束');
    stop.ended = time;
    stop.resolution = fields.reason;
    return { stop };
  }
}
