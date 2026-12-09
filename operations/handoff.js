import { policy, rooms } from '../campus/roster.js';
import { schedule } from './capacity.js';

function ticketCounts(tickets) {
  return {
    booked: tickets.filter(ticket => ticket.status === 'booked').length,
    displaced: tickets.filter(ticket => ticket.status === 'displaced').length,
    cancelled: tickets.filter(ticket => ticket.status === 'cancelled').length,
  };
}

function currentStatus(stop, byTicket) {
  const result = { pending: 0, rearranged: 0, cancelled: 0, displacedAgain: 0 };
  for (const id of stop.affected) {
    const ticket = byTicket.get(id);
    if (ticket.status === 'cancelled') {
      result.cancelled++;
    } else if (ticket.status === 'booked') {
      result.rearranged++;
    } else {
      const relevant = ticket.history.findLast(event => event.type === 'stop');
      if (relevant.stop === stop.id) result.pending++;
      else result.displacedAgain++;
    }
  }
  return result;
}

function waitCounts(waitlist, room, slot) {
  const active = waitlist.filter(entry => entry.room === room.id && entry.start === slot.start);
  return {
    waiting: active.filter(entry => entry.status === 'waiting').length,
    invited: active.filter(entry => entry.status === 'invited').length,
  };
}

function summarizeSlot(room, slot, tickets, waitlist) {
  return {
    start: slot.start,
    status: slot.expired ? 'past' : slot.stopped ? 'stopped' : slot.free === 0 ? 'full' : 'open',
    ...ticketCounts(tickets.filter(ticket => ticket.room === room.id && ticket.start === slot.start)),
    ...waitCounts(waitlist, room, slot),
    free: slot.free,
  };
}

export function handoff(state, day, clock) {
  const selection = state.tickets.filter(ticket => ticket.day === day);
  const waiting = state.waitlist.filter(entry => entry.day === day);
  const byTicket = new Map(selection.map(ticket => [ticket.id, ticket]));
  const stoppages = state.stops.filter(stop => stop.day === day).map(stop => ({
    id: stop.id, room: stop.room, starts: stop.starts, ended: stop.ended,
    total: stop.affected.length,
    outcomes: currentStatus(stop, byTicket),
  }));
  return {
    schema: 1,
    generation: state.generation,
    day,
    totals: ticketCounts(selection),
    timetable: rooms.map(room => ({
      id: room.id,
      name: room.name,
      slots: schedule(state, room, day, clock).map(slot => summarizeSlot(room, slot, selection, waiting)),
    })),
    stoppages,
    waitlist: {
      waiting: waiting.filter(entry => entry.status === 'waiting').length,
      invited: waiting.filter(entry => entry.status === 'invited').length,
      confirmed: waiting.filter(entry => entry.status === 'confirmed').length,
      expired: waiting.filter(entry => entry.status === 'expired').length,
      released: waiting.filter(entry => entry.status === 'released').length,
    },
  };
}

export function handoffText(report) {
  const lines = ['服务日\t设施\t时段\t状态\t有效预约\t待安置\t取消\t可约余位\t候补\t已邀请'];
  const slotStatus = { past: '已开始', stopped: '停机', full: '已约满', open: '可预约' };
  for (const facility of report.timetable) {
    for (const slot of facility.slots) {
      lines.push([
        report.day, facility.name, slot.start, slotStatus[slot.status],
        slot.booked, slot.displaced, slot.cancelled, slot.free, slot.waiting, slot.invited,
      ].join('\t'));
    }
  }
  lines.push('', '停机单\t时段\t状态\t受影响\t待安置\t已改约\t已取消\t再次受影响');
  for (const stop of report.stoppages) {
    const range = stop.starts.map(start => {
      const span = policy.slots.find(slot => slot.start === start);
      return span.start + '–' + span.end;
    });
    const counts = stop.outcomes;
    lines.push([
      stop.id, range.join('、'), stop.ended ? '已恢复' : '停机中', stop.total,
      counts.pending, counts.rearranged, counts.cancelled, counts.displacedAgain,
    ].join('\t'));
  }
  return lines.join('\n') + '\n';
}
