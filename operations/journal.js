import { verifyState } from './ledger-audit.js';
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

const CURRENT_SCHEMA = 2;

function initial() {
  return {
    schema: CURRENT_SCHEMA, generation: 0, nextTicket: 1, nextStop: 1, nextWait: 1,
    tickets: [], stops: [], waitlist: [], receipts: {},
  };
}

function normalise(snapshot) {
  if (snapshot?.schema !== 1 && snapshot?.schema !== CURRENT_SCHEMA) {
    throw new Error('无法读取预约档案格式');
  }
  if (!Number.isSafeInteger(snapshot.generation) || snapshot.generation < 0 ||
      !Number.isSafeInteger(snapshot.nextTicket) || snapshot.nextTicket < 1 ||
      !Number.isSafeInteger(snapshot.nextStop) || snapshot.nextStop < 1 ||
      !Array.isArray(snapshot.tickets) || !Array.isArray(snapshot.stops) ||
      !snapshot.receipts || typeof snapshot.receipts !== 'object' || Array.isArray(snapshot.receipts)) {
    throw new Error('无法读取预约档案格式');
  }
  const migrated = { ...snapshot, schema: CURRENT_SCHEMA };
  if (migrated.waitlist === undefined) migrated.waitlist = [];
  if (migrated.nextWait === undefined) migrated.nextWait = 1;
  if (!Array.isArray(migrated.waitlist) ||
      !Number.isSafeInteger(migrated.nextWait) || migrated.nextWait < 1) {
    throw new Error('无法读取预约档案格式');
  }
  return migrated;
}

export async function saveSnapshot(location, next) {
  await mkdir(dirname(location), { recursive: true });
  const temp = location + '.' + randomUUID() + '.tmp';
  try {
    const handle = await open(temp, 'wx', 0o600);
    try {
      await handle.writeFile(JSON.stringify(next) + '\n');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, location);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

export class Journal {
  #snapshot;
  #pending = Promise.resolve();
  #busy = 0;

  constructor(state, save) {
    this.#snapshot = state;
    this.save = save;
  }

  static async open(path, save = saveSnapshot) {
    let state;
    try {
      const stored = JSON.parse(await readFile(path, 'utf8'));
      state = normalise(stored);
      verifyState(state);
      if (stored.schema !== state.schema || stored.waitlist === undefined ||
          stored.nextWait === undefined) await save(path, state);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      state = initial();
      await save(path, state);
    }
    return new Journal(state, value => save(path, value));
  }

  read(project) {
    return structuredClone(project(this.#snapshot));
  }

  refresh(apply) {
    if (this.#busy) {
      return this.#defer(apply);
    }
    if (!apply(this.#snapshot)) return false;
    this.#snapshot.generation++;
    const persist = this.#pending.then(() => this.save(this.#snapshot));
    this.#pending = persist.catch(() => {});
    return true;
  }

  #defer(apply) {
    const settle = this.#pending.then(async () => {
      if (!apply(this.#snapshot)) return;
      this.#snapshot.generation++;
      await this.save(this.#snapshot);
    });
    this.#pending = settle.catch(() => {});
    return false;
  }

  transact(actor, request, signature, apply) {
    this.#busy++;
    const commit = this.#pending.then(async () => {
      try {
        const key = actor + '/' + request;
        const before = this.#snapshot.receipts[key];
        if (before) return structuredClone({ replayed: true, previous: before });
        const state = structuredClone(this.#snapshot);
        const result = apply(state);
        state.generation++;
        const receipt = { signature, result, generation: state.generation };
        state.receipts[key] = receipt;
        await this.save(state);
        this.#snapshot = state;
        return structuredClone({ replayed: false, previous: receipt });
      } finally {
        this.#busy--;
      }
    });
    this.#pending = commit.catch(() => {});
    return commit;
  }
}
