const panel = document.querySelector('#task-panel');
const directory = document.querySelector('#directory');
const message = document.querySelector('#page-message');
const person = document.body.dataset.person;
const day = document.querySelector('#day').value;
const nav = document.querySelector('nav');
const features = {
  book: () => import('./reserve.js'),
  tickets: () => import('./receipts.js'),
  staff: () => import('./maintenance.js'),
  shift: () => import('./shift.js'),
};
let activeController;
let view;
let changed = false;
let currentTicket;

async function request(url, signal, data) {
  const response = await fetch(url, {
    signal,
    ...(data === undefined ? {} : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }),
  });
  const value = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(value.message ?? '服务暂不可用'), { code: value.code, details: value.details });
  }
  return value;
}

function localApi(signal) {
  const root = '/api/residents/' + encodeURIComponent(person);
  const staff = '/api/maintenance';
  const read = url => request(url, signal);
  const post = (url, data, submission = crypto.randomUUID()) => {
    changed = true;
    return request(url, signal, { request: submission, ...data });
  };
  return {
    slots: () => read(root + '/availability?day=' + encodeURIComponent(day)),
    tickets: () => read(root + '/tickets'),
    ticket: ticket => read(root + '/tickets/' + encodeURIComponent(ticket)),
    book: (choice, token) => post(root + '/book', choice, token),
    cancel: (ticket, revision, token) => post(root + '/cancel/' + encodeURIComponent(ticket), { revision }, token),
    move: (ticket, revision, choice, token) => post(root + '/move/' + encodeURIComponent(ticket), { revision, ...choice }, token),
    maintenance: () => read(staff),
    handoff: () => read('/api/handoff?day=' + encodeURIComponent(day)),
    handoffUrl: '/api/handoff/export?day=' + encodeURIComponent(day),
    stop: (data, token) => post(staff, data, token),
    reopen: (id, reason, token) => post(staff + '/' + encodeURIComponent(id), { reason }, token),
  };
}

function go(section, args) {
  const id = section === 'tickets' && args?.ticket ? 'tickets/' + args.ticket : section;
  if (location.hash !== '#' + id) history.pushState(null, '', '#' + id);
  return render(section, args);
}

async function availability(api, active) {
  const data = await api.slots();
  if (!active()) return;
  for (const room of data.rooms) {
    const article = directory.querySelector('[data-place="' + room.id + '"]');
    for (const slot of room.slots) {
      const control = article.querySelector('[data-start="' + slot.start + '"]');
      control.disabled = !room.eligible || slot.free < 1;
      control.previousElementSibling.textContent = slot.expired ? '已开始'
        : slot.stopped ? '停机' : slot.free ? '余 ' + slot.free + ' 台' : '已约满';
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
      const rooms = JSON.parse(document.querySelector('#campus-rooms').textContent);
      await module.mount({
        panel, api, day, person, rooms, active, args,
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
  const match = location.hash.match(/^#(tickets|staff|shift)(?:\/(T\d+))?$/);
  if (match) render(match[1], { ticket: match[2] });
  else render('availability');
}

nav.addEventListener('click', event => {
  const section = event.target.closest('[data-section]')?.dataset.section;
  if (!section || event.metaKey || event.ctrlKey || event.shiftKey) return;
  event.preventDefault();
  if (view !== section || currentTicket) go(section);
});

directory.addEventListener('click', event => {
  const control = event.target.closest('[data-book]');
  if (!control || control.disabled) return;
  const { room, day, start } = control.dataset;
  render('book', { room, day, start });
});

window.addEventListener('popstate', fromHash);
window.addEventListener('pageshow', event => {
  if (event.persisted) {
    changed = true;
    fromHash();
  }
});
fromHash();
