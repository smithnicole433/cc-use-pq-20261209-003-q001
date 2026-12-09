export function el(tag, attrs, ...contents) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs ?? {})) {
    if (value == null || value === false) continue;
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
    else element.setAttribute(name, value === true ? '' : value);
  }
  element.append(...contents.flat().filter(content => content != null));
  return element;
}

export function field(name, element) {
  return el('label', { class: 'field' }, el('span', null, name), element);
}

export function choose(name, choices, preselected) {
  const result = el('select', { 'aria-label': name }, choices.map(choice =>
    el('option', { value: choice.id }, choice.label)));
  if (preselected !== undefined) result.value = preselected;
  return result;
}

export function button(text, action, css) {
  return el('button', { type: 'button', onclick: action, class: css }, text);
}

export function banner(text, type = 'status') {
  return el('p', { class: 'notice', role: type }, text);
}

export function heading(text, description) {
  return el('header', { class: 'intro' }, el('h1', null, text), description && el('p', null, description));
}

export function update(message, output) {
  output.replaceChildren(banner(message));
}

export function displayError(error, output) {
  output.replaceChildren(banner(error.message || '操作未完成', 'alert'));
}

export async function withButton(control, operation, output) {
  control.disabled = true;
  try {
    await operation();
  } catch (error) {
    if (error.name !== 'AbortError') displayError(error, output);
  } finally {
    control.disabled = false;
  }
}

export function choices(container, name, records) {
  container.replaceChildren(...records.map(record => {
    const check = el('input', { type: 'checkbox', value: record.id, name });
    return el('label', { class: 'check' }, check, record.label);
  }));
}

export function selected(container) {
  return [...container.querySelectorAll('input:checked')].map(input => input.value);
}

export function listing(headings, data) {
  return el('div', { class: 'table-scroll' }, el('table', null,
    el('thead', null, el('tr', null, headings.map(title => el('th', { scope: 'col' }, title)))),
    el('tbody', null, data.map(row => el('tr', null, row.map(cell => el('td', null, cell))))),
  ));
}
