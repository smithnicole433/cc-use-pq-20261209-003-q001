import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { CampusError, invalid, studentOf, unknown } from '../campus/roster.js';
import { handoffText } from '../operations/handoff.js';
import { document } from './views.js';
import { modes } from './publish-assets.js';

async function body(request) {
  if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new CampusError(415, 'media-type', '操作需要 JSON 请求');
  }
  let size = 0;
  const pieces = [];
  for await (const piece of request) {
    size += piece.length;
    if (size <= 32768) pieces.push(piece);
  }
  if (size > 32768) throw new CampusError(413, 'request-size', '提交的数据过大');
  try {
    const value = JSON.parse(Buffer.concat(pieces).toString());
    if (!value || Array.isArray(value) || typeof value !== 'object') throw Error('object expected');
    return value;
  } catch {
    throw invalid('json', '请输入有效的 JSON 对象');
  }
}

function respond(response, status, bytes, type, headers = {}) {
  response.writeHead(status, {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(bytes),
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  response.end(bytes);
}

function sendJson(response, status, value) {
  respond(response, status, JSON.stringify(value), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
}

function method(request, response, required) {
  if (request.method !== required) {
    response.setHeader('Allow', required);
    throw new CampusError(405, 'method', '请求方法不受支持');
  }
}

function parameter(url, key, fallback) {
  const values = url.searchParams.getAll(key);
  if (values.length > 1) throw invalid('parameter', '不可重复指定 ' + key);
  return values[0] ?? fallback;
}

const studentRoutes = /^\/api\/residents\/([a-z]+)\/([a-z]+)(?:\/(W?T?\d+))?$/;

async function studentResource(desk, request, response, url, person, name, target) {
  studentOf(person);
  if (name === 'availability') {
    method(request, response, 'GET');
    return sendJson(response, 200, desk.browse(person, parameter(url, 'day', desk.dates()[0])));
  }
  if (name === 'tickets') {
    method(request, response, 'GET');
    return sendJson(response, 200, target ? desk.ticket(person, target) : desk.tickets(person));
  }
  if (name === 'waitlist') {
    method(request, response, 'GET');
    return sendJson(response, 200, desk.waitlist(person));
  }
  const requiresTarget = ['move', 'cancel', 'confirm', 'leave'].includes(name);
  const allowed = ['book', 'wait', 'move', 'cancel', 'confirm', 'leave'].includes(name);
  if (allowed && Boolean(target) === requiresTarget) {
    method(request, response, 'POST');
    const change = await desk.submit(person, await body(request), name, target);
    const created = ['book', 'wait'].includes(name) && !change.replayed;
    return sendJson(response, created ? 201 : 200, change);
  }
  throw unknown('route', '此页面不存在');
}

async function staffResource(desk, request, response, target) {
  if (!target && request.method === 'GET') return sendJson(response, 200, desk.stops());
  method(request, response, 'POST');
  const result = await desk.submit('staff', await body(request), target ? 'reopen' : 'stop', target);
  sendJson(response, target || result.replayed ? 200 : 201, result);
}

export async function createCampusServer(desk, assets, logger = console) {
  const css = await readFile(new URL('./campus.css', import.meta.url));
  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      if (url.pathname === '/') {
        method(request, response, 'GET');
        const mode = parameter(url, 'delivery', 'split');
        if (!modes.includes(mode)) throw invalid('delivery', '请选择有效的页面交付版本');
        const day = parameter(url, 'day', desk.dates()[0]);
        const data = desk.browse(parameter(url, 'person', 'lin'), day);
        return respond(response, 200, document({ data, mode, dates: desk.dates() }), 'text/html; charset=utf-8',
          { 'Cache-Control': 'no-store' });
      }
      if (url.pathname === '/campus.css') {
        method(request, response, 'GET');
        return respond(response, 200, css, 'text/css; charset=utf-8', { 'Cache-Control': 'no-cache' });
      }
      const asset = assets.get(url.pathname);
      if (asset) {
        method(request, response, 'GET');
        const headers = {
          ETag: asset.tag,
          'Cache-Control': asset.entry ? 'no-cache' : 'public, max-age=31536000, immutable',
        };
        const current = request.headers['if-none-match'] === asset.tag;
        return respond(response, current ? 304 : 200, current ? '' : asset.contents, 'text/javascript', headers);
      }
      const student = url.pathname.match(studentRoutes);
      if (student) return await studentResource(desk, request, response, url, ...student.slice(1));
      if (url.pathname === '/api/handoff' || url.pathname === '/api/handoff/export') {
        method(request, response, 'GET');
        const report = desk.handoff(parameter(url, 'day', desk.dates()[0]));
        if (url.pathname === '/api/handoff') return sendJson(response, 200, report);
        return respond(response, 200, handoffText(report), 'text/tab-separated-values; charset=utf-8', {
          'Cache-Control': 'no-store',
          'Content-Disposition': 'attachment; filename="campus-' + report.day + '.tsv"',
        });
      }
      const staff = url.pathname.match(/^\/api\/maintenance(?:\/(M\d+))?$/);
      if (staff) return await staffResource(desk, request, response, staff[1]);
      throw unknown('route', '此页面不存在');
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof CampusError) {
        return sendJson(response, error.status, { code: error.code, message: error.message, details: error.details });
      }
      logger.error(error);
      return sendJson(response, 500, { code: 'internal', message: '操作未完成，请稍后重试' });
    }
  });
}

export async function startServer(server, port = 0) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return 'http://127.0.0.1:' + server.address().port;
}

export async function closeServer(server) {
  if (!server?.listening) return;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
