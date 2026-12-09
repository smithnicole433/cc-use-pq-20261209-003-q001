import { banner, el, heading, listing } from './widgets.js';

const labels = { past: '已开始', stopped: '停机', full: '已约满', open: '可预约' };

function roomCards(report) {
  return el('div', { class: 'room-grid' }, report.timetable.map(room =>
    el('section', { class: 'room' },
      el('h2', null, room.name),
      listing(['时段', '状态', '已约', '待安置', '候补', '已邀请', '余位'], room.slots.map(slot => [
        slot.start, labels[slot.status], slot.booked, slot.displaced, slot.waiting, slot.invited, slot.free,
      ])))));
}

function changes(report) {
  return report.stoppages.length
    ? listing(['停机单', '时段', '受影响', '待安置', '已改约', '已取消', '再次受影响'],
      report.stoppages.map(stop => [
        stop.id, stop.starts.join('、'), stop.total,
        stop.outcomes.pending, stop.outcomes.rearranged, stop.outcomes.cancelled, stop.outcomes.displacedAgain,
      ]))
    : banner('本日没有停机影响');
}

export async function mount(context) {
  const report = await context.api.handoff();
  if (!context.active()) return;
  const totals = report.totals;
  context.panel.replaceChildren(
    heading('本日交班', report.day),
    banner('有效预约 ' + totals.booked + ' 张 · 待安置 ' + totals.displaced + ' 张 · 已取消 ' + totals.cancelled +
      ' 张 · 候补 ' + report.waitlist.waiting + ' 人 · 已邀请 ' + report.waitlist.invited + ' 人'),
    el('a', { class: 'action-link', href: context.api.handoffUrl, download: true }, '下载本日交班表'),
    el('h2', null, '设施状态'), roomCards(report),
    el('h2', null, '停机后的办理进展'), changes(report),
  );
}
