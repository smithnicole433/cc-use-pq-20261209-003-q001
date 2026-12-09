export const rooms = [
  { id: 'north', name: '北苑洗衣间', zone: 'north', machines: 2, access: '北苑宿舍' },
  { id: 'east', name: '东苑洗衣间', zone: 'east', machines: 3, access: '东苑宿舍' },
  { id: 'commons', name: '活动中心洗衣间', zone: 'shared', machines: 2, access: '全部宿舍' },
];

export const students = [
  { id: 'lin', name: '林青', home: 'north' },
  { id: 'he', name: '何雨', home: 'north' },
  { id: 'xue', name: '薛然', home: 'north' },
  { id: 'yu', name: '于晴', home: 'east' },
];

export const policy = Object.freeze({
  slots: Object.freeze([
    { start: '17:00', end: '17:45' },
    { start: '18:00', end: '18:45' },
    { start: '19:00', end: '19:45' },
    { start: '20:00', end: '20:45' },
  ].map(Object.freeze)),
  dailyLimit: 1,
  inviteSeconds: 90,
  maxServiceDates: 14,
});

export class CampusError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function unknown(code, message) {
  return new CampusError(404, code, message);
}

export function invalid(code, message) {
  return new CampusError(400, code, message);
}

export function denied(code, message) {
  return new CampusError(403, code, message);
}

export function conflict(code, message, details) {
  return new CampusError(409, code, message, details);
}

export function studentOf(id) {
  const student = students.find(person => person.id === id);
  if (!student) throw unknown('student', '当前身份找不到');
  return student;
}

export function roomOf(id) {
  const room = rooms.find(place => place.id === id);
  if (!room) throw unknown('room', '洗衣间不存在');
  return room;
}

export function canEnter(person, room) {
  return room.zone === 'shared' || person.home === room.zone;
}

function shifted(date, days) {
  const moment = new Date(date + 'T00:00:00.000Z');
  moment.setUTCDate(moment.getUTCDate() + days);
  return moment.toISOString().slice(0, 10);
}

export function localDay(clock) {
  return new Date(clock().getTime() + 8 * 3600000).toISOString().slice(0, 10);
}

export function serviceDates(clock) {
  const today = localDay(clock);
  return Array.from({ length: policy.maxServiceDates }, (_, index) => shifted(today, index));
}

export function readDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw invalid('date', '请输入有效的服务日期');
  }
  const moment = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(moment.getTime()) || moment.toISOString().slice(0, 10) !== value) {
    throw invalid('date', '请输入有效的服务日期');
  }
  return value;
}

export function readServiceDay(value, clock) {
  if (typeof value !== 'string' || !serviceDates(clock).includes(value)) {
    throw invalid('date', '请选择预约开放期内的日期');
  }
  return value;
}

export function readSlot(value) {
  if (!policy.slots.some(slot => slot.start === value)) {
    throw invalid('slot', '请选择设施开放的时段');
  }
  return value;
}

export function isFuture(day, start, clock) {
  return Date.parse(day + 'T' + start + ':00+08:00') > clock().getTime();
}

export function readReason(value, limit = 160) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > limit) throw invalid('reason', '请填写有效的事由说明');
  return text;
}

export function readRevision(value) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw invalid('revision', '请提供有效的最新票面');
  }
  return value;
}

export function readSubmission(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9-]{8,72}$/.test(value)) {
    throw invalid('submission', '请提供有效的操作编号');
  }
  return value;
}
