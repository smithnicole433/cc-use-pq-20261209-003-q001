import { banner, button, displayError, el, heading, listing, withButton } from './widgets.js';

const labels = {
  join: '加入候补', invite: '获得邀请', expire: '邀请超时', release: '名额退回',
  withdraw: '退出候补', confirm: '确认成票', pause: '邀请暂缓',
};

export function statusText(entry) {
  if (entry.status === 'waiting' && entry.paused) return '时段停机，恢复后会重新邀请';
  if (entry.status === 'waiting') return '候补中 · 第 ' + entry.position + ' 位';
  if (entry.status === 'invited') return '已获邀请 · 请在倒计时内确认';
  if (entry.status === 'confirmed') return '已确认 · 预约票 ' + (entry.ticketId ?? '');
  if (entry.status === 'expired') return '确认时间已过，邀请已失效';
  if (entry.status === 'released') return '名额已退回，顺延给下一位';
  if (entry.status === 'left') return '已退出候补';
  return entry.status;
}

function facts(entry, context) {
  const list = el('div', { class: 'wait-facts' }, banner(statusText(entry)));
  if (entry.status === 'waiting') {
    list.append(el('p', null, entry.position === 1
      ? '你排在最前面，时段腾出后会自动邀请你。'
      : '前面还有 ' + (entry.position - 1) + ' 位候补，请稍后再查看。'));
  }
  if (entry.status === 'invited') {
    const line = el('span', { class: 'countdown' });
    const base = Number(entry.remainingMs ?? 0);
    const loaded = Date.now();
    const tick = () => {
      const left = Math.max(0, base - (Date.now() - loaded));
      line.textContent = left
        ? '剩余 ' + Math.floor(left / 60000) + ':' + String(Math.floor(left / 1000) % 60).padStart(2, '0')
        : '已到确认时限';
    };
    tick();
    const timer = setInterval(() => {
      if (!context.active()) clearInterval(timer);
      else tick();
    }, 1000);
    list.append(el('p', null, '这个名额已为你保留，普通预约不能占用。', line));
  }
  return list;
}

async function show(context, entryId, info, ticketId) {
  const entries = await context.api.waitlist();
  if (!context.active()) return;
  const { args } = context;
  const entry = entries.find(item => item.id === entryId) ??
    entries.find(item => item.room === args.room && item.start === args.start &&
      ['waiting', 'invited'].includes(item.status));
  const back = button('返回余位', () => context.go('availability'));
  if (!entry) {
    context.panel.replaceChildren(
      heading('候补办理', '这个时段目前没有你的候补记录。'), back,
    );
    return;
  }
  const availability = await context.api.slots(entry.day);
  if (!context.active()) return;
  const place = availability.rooms.find(room => room.id === entry.room);
  const output = el('div', { 'aria-live': 'polite' }, info ? banner(info) : null);
  const actions = el('div', { class: 'actions' }, back);
  if (entry.status === 'invited' && !ticketId) {
    const take = button('确认候补', () => withButton(take, () => confirm(context, entry, output), output), 'primary');
    actions.append(take);
    actions.append(button('退出候补', () => withButton(leave, () => withdraw(context, entry, output), output)));
  }
  const finalTicket = ticketId ?? entry.ticketId;
  if (entry.status === 'confirmed' && finalTicket) {
    actions.append(button('查看预约票 ' + finalTicket, () => context.go('tickets', { ticket: finalTicket }), 'primary'));
  }
  if (entry.status === 'waiting') {
    actions.append(button('退出候补', () => withButton(leave, () => withdraw(context, entry, output), output)));
  }
  context.panel.replaceChildren(
    heading('候补办理', [place?.name, entry.day, entry.start].filter(Boolean).join(' · ')),
    facts(entry, context), actions, output,
    el('h2', null, '候补记录'),
    listing(['时间', '动作', '说明'], entry.events.map(event => [
      event.time.slice(5, 16).replace('T', ' '),
      labels[event.type] ?? event.type,
      event.reason === 'timeout' ? '超过确认时限'
        : event.reason === 'booked-elsewhere' ? '同日已在别处预约'
          : event.type === 'invite' ? '确认至 ' + event.expiresAt.slice(11, 16) : '–',
    ])),
  );
}

async function confirm(context, entry, output) {
  try {
    const result = await context.api.confirm(entry.id);
    if (!context.active()) return;
    context.changed();
    await show(context, entry.id, '已确认 ' + result.ticket.id, result.ticket.id);
  } catch (error) {
    if (!context.active()) return;
    if (['wait-expired', 'wait-closed', 'daily-limit', 'full'].includes(error.code)) context.changed();
    displayError(error, output);
  }
}

async function withdraw(context, entry, output) {
  try {
    await context.api.leave(entry.id);
    if (!context.active()) return;
    context.changed();
    await show(context, entry.id, '已退出候补');
  } catch (error) {
    if (!context.active()) return;
    displayError(error, output);
  }
}

async function join(context, room, day, start) {
  const output = el('div', { 'aria-live': 'polite' });
  context.panel.replaceChildren(heading('加入候补', room + ' · ' + day + ' · ' + start), output);
  try {
    const result = await context.api.wait({ room, day, start });
    if (!context.active()) return;
    context.changed();
    await show(context, result.entry.id, '已加入候补 ' + result.entry.id);
  } catch (error) {
    if (!context.active()) return;
    if (['full', 'waitlist-open', 'waitlist-limit', 'daily-limit', 'stopped', 'past'].includes(error.code)) {
      context.changed();
    }
    displayError(error, output);
  }
}

async function index(context) {
  const entries = await context.api.waitlist();
  if (!context.active()) return;
  context.panel.replaceChildren(
    heading('我的候补', '按加入时间查看。'),
    entries.length
      ? listing(['候补号', '时段', '状态', '操作'], entries.map(entry => [
        entry.id, entry.day + ' ' + entry.start, statusText(entry),
        button('查看 ' + entry.id, () => context.go('wait', { entry: entry.id, room: entry.room, start: entry.start, day: entry.day })),
      ]))
      : banner('还没有候补记录'),
  );
}

export async function mount(context) {
  const args = context.args ?? {};
  if (args.entry) return show(context, args.entry);
  if (!args.room) return index(context);
  return join(context, args.room, args.day, args.start);
}
