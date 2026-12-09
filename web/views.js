import { rooms, students } from '../campus/roster.js';

const htmlCharacters = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = text => String(text).replace(/[&<>"']/g, character => htmlCharacters[character]);

function option(value, label, selected) {
  return `<option value="${escape(value)}"${value === selected ? ' selected' : ''}>${escape(label)}</option>`;
}

function statusOf(slot) {
  if (slot.expired) return '已开始';
  if (slot.stopped) return '停机';
  return slot.free ? '余 ' + slot.free + ' 台' : '已约满';
}

function slotHtml(slot, room, day) {
  const enabled = room.eligible && slot.free > 0;
  return `<li class="slot">
    <span>${escape(slot.start)}–${escape(slot.end)}</span>
    <span class="slot-status">${statusOf(slot)}</span>
    <button type="button" data-book data-room="${escape(room.id)}" data-day="${escape(day)}" data-start="${escape(slot.start)}"
      aria-label="预约${escape(room.name)} ${escape(slot.start)}"${enabled ? '' : ' disabled'}>预约</button>
  </li>`;
}

function roomHtml(room, day) {
  return `<article class="room" data-place="${escape(room.id)}">
    <header><h2>${escape(room.name)}</h2><p>${escape(room.access)} · ${room.machines} 台
    ${room.eligible ? '' : ' · 当前宿舍不可预约'}</p></header>
    <ol class="slots">${room.slots.map(slot => slotHtml(slot, room, day)).join('')}</ol>
  </article>`;
}

export function composeDirectory(data) {
  return data.rooms.map(room => roomHtml(room, data.day)).join('');
}

export function document({ data, dates, mode }) {
  const home = new URLSearchParams({ delivery: mode, person: data.student.id, day: data.day });
  const makeLink = id => '/?' + home + '#' + id;
  const staffRooms = rooms.map(room => ({ id: room.id, label: room.name }));
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>宿舍洗衣预约台</title>
<link rel="stylesheet" href="/campus.css">
</head>
<body data-person="${escape(data.student.id)}" data-mode="${escape(mode)}">
<header class="top">
  <div class="top-inner">
    <a href="/?${escape(home)}" class="brand">宿舍洗衣预约台</a>
    <nav aria-label="服务">
      <a href="${escape(makeLink('availability'))}" data-section="availability" aria-current="page">查余位</a>
      <a href="${escape(makeLink('tickets'))}" data-section="tickets">预约票</a>
      <a href="${escape(makeLink('staff'))}" data-section="staff">运营</a>
    </nav>
  </div>
</header>
<main class="layout">
  <form method="get" action="/" id="parameters">
    <input name="delivery" type="hidden" value="${escape(mode)}">
    <label>演示身份 <select name="person" id="person">
      ${students.map(person => option(person.id, person.name, data.student.id)).join('')}
    </select></label>
    <label>服务日 <select name="day" id="day">${dates.map(day => option(day, day, data.day)).join('')}</select></label>
    <button type="submit">查看</button>
  </form>
  <p id="page-message" class="feedback" role="status"></p>
  <section id="directory" aria-labelledby="availability-title">
    <div class="intro">
      <h1 id="availability-title">查找可约时段</h1>
      <p>每日可保留一张待使用的预约票。停机后的改约可在预约票内办理。</p>
    </div>
    <div class="room-grid">${composeDirectory(data)}</div>
  </section>
  <section id="task-panel" data-state="closed" hidden aria-label="办理区"></section>
</main>
<script type="application/json" id="campus-rooms">${JSON.stringify(staffRooms).replaceAll('<', '\\u003c')}</script>
<script type="module" src="/assets/${escape(mode)}/campus.js"></script>
</body>
</html>`;
}
