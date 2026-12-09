import { banner, button, displayError, el, heading, withButton } from './widgets.js';

export async function mount(context) {
  const { panel, api, args, active } = context;
  const { room, day, start } = args;
  const results = el('div', { 'aria-live': 'polite' });
  const token = crypto.randomUUID();
  const availability = await api.slots();
  if (!active()) return;
  const place = availability.rooms.find(place => place.id === room);
  const slot = place?.slots.find(slot => slot.start === start);
  const title = heading('确认预约', place?.name + ' · ' + day + ' · ' + start);
  const back = button('返回余位', () => context.go('availability'));
  const confirm = button('确认此时段', () => withButton(confirm, reserve, results), 'primary');

  async function reserve() {
    try {
      const result = await api.book({ room, day, start }, token);
      if (!active()) return;
      context.changed();
      confirm.remove();
      results.replaceChildren(
        banner('已预约 ' + result.ticket.id),
        button('查看预约票', () => context.go('tickets', { ticket: result.ticket.id }), 'primary'),
      );
    } catch (error) {
      if (!active()) return;
      if (['full', 'past', 'stopped', 'daily-limit'].includes(error.code)) {
        context.changed();
        confirm.remove();
      }
      displayError(error, results);
    }
  }

  if (!slot || !place.eligible || slot.free < 1) {
    context.changed();
    panel.replaceChildren(title, banner('当前时段无法预约'), back);
    return;
  }
  panel.replaceChildren(title, banner('当前可预约 ' + slot.free + ' 台'), el('div', { class: 'actions' }, back, confirm), results);
}
