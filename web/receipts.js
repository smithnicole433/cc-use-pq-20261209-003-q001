import { banner, button, choose, el, field, heading, listing, withButton } from './widgets.js';

const states = { booked: '预约有效', displaced: '待重新安置', cancelled: '已取消' };
const eventLabels = { book: '预约', stop: '停机影响', move: '重新安置', cancel: '取消' };
const roomName = (context, id) => context.rooms.find(room => room.id === id)?.label ?? id;
const position = (context, item) => roomName(context, item.room) + ' · ' + item.day + ' ' + item.start;

function historyPanel(context, ticket) {
  return listing(['票面', '操作', '时段', '说明'], ticket.history.map(event => [
    'v' + event.revision,
    eventLabels[event.type],
    event.from ? position(context, event.from) + ' → ' + position(context, event.to)
      : position(context, event.at),
    event.reason ?? '–',
  ]));
}

function cancelPanel(context, item, output) {
  const toggle = button('取消预约', () => {
    const leave = button('保留预约', () => {
      confirmation.hidden = true;
      toggle.disabled = false;
      toggle.focus();
    });
    const confirm = button('确认取消', () => withButton(confirm, async () => {
      try {
        await context.api.cancel(item.id, item.revision);
        if (!context.active()) return;
        context.changed();
        await showTicket(context, item.id, '预约已取消');
      } catch (error) {
        if (error.code !== 'stale-ticket') throw error;
        if (context.active()) await showTicket(context, item.id, error.message);
      }
    }, output));
    confirmation.replaceChildren(banner('取消后该服务日可重新预约。'), leave, confirm);
    confirmation.hidden = false;
    toggle.disabled = true;
    leave.focus();
  });
  const confirmation = el('div', { class: 'actions', hidden: true });
  return el('div', { class: 'cancel-area' }, toggle, confirmation);
}

function movePanel(context, item, options, output) {
  if (!options.length) return banner('同一服务日暂时没有可改约的时段。');
  const optionsForUser = options.map((option, index) => ({
    id: String(index),
    label: position(context, option) + ' · 余 ' + option.free + ' 台',
  }));
  const select = choose('替代时段', optionsForUser);
  const save = button('确认改约', () => withButton(save, async () => {
    const selected = options[Number(select.value)];
    const { room, day, start } = selected;
    try {
      await context.api.move(item.id, item.revision, { room, day, start });
      if (!context.active()) return;
      context.changed();
      await showTicket(context, item.id, '改约成功');
    } catch (error) {
      if (!['stale-ticket', 'full', 'past', 'stopped'].includes(error.code)) throw error;
      if (context.active()) await showTicket(context, item.id, error.message);
    }
  }, output), 'primary');
  return el('div', { class: 'actions' }, field('替代时段', select), save);
}

const waitLabels = {
  waiting: '候补中', invited: '候补已获邀请', confirmed: '候补已确认并生成这张预约票',
  expired: '候补邀请已超时', released: '候补邀请已退回', left: '已退出候补',
};

function waitPanel(wait) {
  if (!wait) return null;
  const lines = [banner('候补 ' + wait.id + ' · ' + waitLabels[wait.status])];
  if (wait.status === 'confirmed') lines.push(el('p', null, '这张预约票来自候补确认，重复提交不会生成第二张票。'));
  return el('div', { class: 'wait-facts' }, lines);
}

async function showTicket(context, id, info = '') {
  const { ticket, alternatives, wait } = await context.api.ticket(id);
  if (!context.active()) return;
  const result = el('div', { 'aria-live': 'polite' }, info ? banner(info) : null);
  const tools = el('div', { class: 'actions' });
  if (ticket.status === 'displaced') tools.append(movePanel(context, ticket, alternatives, result));
  if (ticket.status !== 'cancelled') tools.append(cancelPanel(context, ticket, result));
  context.panel.replaceChildren(
    heading('预约票 ' + ticket.id, position(context, ticket)),
    banner(states[ticket.status] + ' · v' + ticket.revision),
    waitPanel(wait),
    button('返回预约票列表', () => context.go('tickets')),
    tools, result, el('h2', null, '办理记录'), historyPanel(context, ticket),
  );
}

async function showList(context) {
  const tickets = await context.api.tickets();
  if (!context.active()) return;
  const rows = tickets.map(ticket => [
    ticket.id,
    position(context, ticket),
    states[ticket.status],
    button('查看 ' + ticket.id, () => context.go('tickets', { ticket: ticket.id })),
  ]);
  context.panel.replaceChildren(
    heading('我的预约票', '按办理时间查看。'),
    rows.length ? listing(['票号', '时段', '状态', '操作'], rows) : banner('还没有预约票'),
  );
}

export async function mount(context) {
  if (context.args.ticket) return showTicket(context, context.args.ticket);
  return showList(context);
}
