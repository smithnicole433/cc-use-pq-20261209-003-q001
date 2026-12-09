const panel = document.querySelector('#task-panel');
const directory = document.querySelector('#directory');
const message = document.querySelector('#page-message');
const person = document.body.dataset.person;
const day = document.querySelector('#day').value;
const nav = document.querySelector('nav');
const features = {
  book: () => import('./reserve.js'),
  wait: () => import('./waitlist.js'),
  tickets: () => import('./receipts.js'),
  staff: () => import('./maintenance.js'),
  shift: () => import('./shift.js'),
};
let activeController;
let view;
let changed = false;
let currentTicket;

async function request(url, signal, data) {
  const init = data === undefined ? { signal } : {
    signal, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  };
  const response = await fetch(url, init);
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.message ?? '服务暂不可用'), value);
  return value;
}

function localApi(signal) {
  const root = '/api/residents/' + encodeURIComponent(person);
  const read = url => request(url, signal);
  const send = (url, body) => {
    changed = true;
    return request(url, signal, { request: crypto.randomUUID(), ...body });
  };
  const ref = (path, id) => root + '/' + path + '/' + encodeURIComponent(id);
  return {
    slots: (forDay = day) => read(root + '/availability?day=' + encodeURIComponent(forDay)),
    tickets: () => read(root + '/tickets'),
    ticket: id => read(ref('tickets', id)),
    book: choice => send(root + '/book', choice),
    cancel: (id, revision) => send(ref('cancel', id), { revision }),
    move: (id, revision, choice) => send(ref('move', id), { revision, ...choice }),
    wait: choice => send(root + '/wait', choice),
    waitlist: () => read(root + '/waitlist'),
    confirm: id => send(ref('confirm', id), {}),
    leave: id => send(ref('leave', id), {}),
    maintenance: () => read('/api/maintenance'),
    handoff: () => read('/api/handoff?day=' + encodeURIComponent(day)),
    handoffUrl: '/api/handoff/export?day=' + encodeURIComponent(day),
    stop: data => send('/api/maintenance', data),
    reopen: (id, reason) => send('/api/maintenance/' + encodeURIComponent(id), { reason }),
  };
}

function go(section, args) {
  const id = section + (args?.ticket ? '/' + args.ticket : args?.entry ? '/' + args.entry : '');
  if (location.hash !== '#' + id) history.pushState(null, '', '#' + id);
  return render(section, args);
}

function label(slot) {
  if (slot.expired) return '已开始';
  return slot.stopped ? '停机' : slot.free ? '余 ' + slot.free + ' 台'
    : slot.waiting ? '已约满 · 候补 ' + slot.waiting + ' 人' : '已约满';
}

async function availability(api, active) {
  const data = await api.slots();
  if (!active()) return;
  for (const room of data.rooms) {
    const article = directory.querySelector('[data-place="' + room.id + '"]');
    for (const slot of room.slots) {
      const control = article.querySelector('[data-start="' + slot.start + '"]');
      control.previousElementSibling.textContent = label(slot);
      const entry = data.waitlist.find(item => item.room === room.id && item.start === slot.start &&
        ['waiting', 'invited'].includes(item.status));
      for (const key of ['book', 'wait', 'entry']) control.removeAttribute('data-' + key);
      const open = slot.free > 0 && room.eligible;
      control.textContent = entry ? (entry.status === 'invited' ? '确认候补' : '候补第 ' + entry.position + ' 位')
        : open ? '预约' : '候补';
      control.disabled = !entry && !open && (!room.eligible || slot.expired || slot.stopped);
      if (entry) control.dataset.entry = entry.id;
      else if (open) control.dataset.book = '';
      else if (!control.disabled) control.dataset.wait = '';
    }
  }
  changed = false;
}

async function render(section = 'availability', args = {}) {
  activeController?.abort();
  activeController = new AbortController();
  const { signal } = activeController;
  const active = () => !signal.aborted;
  const api = localApi(signal);
  view = section;
  for (const link of nav.querySelectorAll('a')) {
    if (link.dataset.section === section) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  currentTicket = section === 'tickets' ? args.ticket : undefined;
  const showDirectory = section === 'availability';
  directory.hidden = !showDirectory;
  panel.hidden = showDirectory;
  panel.dataset.state = 'loading';
  panel.replaceChildren();
  message.textContent = showDirectory && !changed ? '' : '正在加载';
  try {
    if (showDirectory) {
      if (changed) await availability(api, active);
    } else {
      const module = await features[section]();
      if (!active()) return;
      await module.mount({
        panel, api, day, person, active, args,
        rooms: JSON.parse(document.querySelector('#campus-rooms').textContent),
        changed: () => { changed = true; },
        go,
      });
    }
    if (!active()) return;
    panel.dataset.state = section;
    message.textContent = '';
    performance.mark('campus:' + section + ':ready');
  } catch (error) {
    if (!active()) return;
    const failure = document.createElement('p');
    failure.textContent = error.message;
    failure.setAttribute('role', 'alert');
    message.replaceChildren(failure);
    panel.dataset.state = 'error';
  }
}

function fromHash() {
  const match = location.hash.match(/^#(tickets|staff|shift|wait)(?:\/([TW]\d+))?$/);
  if (!match) return render('availability');
  const [, section, target] = match;
  if (section === 'wait') return render('wait', target ? { entry: target } : { mode: 'list' });
  return render(section, { ticket: target });
}

nav.addEventListener('click', event => {
  const section = event.target.closest('[data-section]')?.dataset.section;
  if (!section || event.metaKey || event.ctrlKey || event.shiftKey) return;
  event.preventDefault();
  if (view !== section || currentTicket) go(section);
});

directory.addEventListener('click', event => {
  const control = event.target.closest('button[data-book], button[data-wait], button[data-entry]');
  if (!control || control.disabled) return;
  const { room, day, start, entry } = control.dataset;
  if (entry) render('wait', { entry, room, day, start });
  else if (control.dataset.wait !== undefined) render('wait', { room, day, start });
  else render('book', { room, day, start });
});

window.addEventListener('popstate', fromHash);
window.addEventListener('pageshow', event => {
  if (event.persisted) {
    changed = true;
    fromHash();
  }
});
fromHash();
