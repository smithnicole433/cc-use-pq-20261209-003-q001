import { verifyState } from './ledger-audit.js';
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

function initial() {
  return { schema: 1, generation: 0, nextTicket: 1, nextStop: 1, tickets: [], stops: [], receipts: {} };
}

function validate(snapshot) {
  if (snapshot?.schema !== 1 ||
      !Number.isSafeInteger(snapshot.generation) || snapshot.generation < 0 ||
      !Number.isSafeInteger(snapshot.nextTicket) || snapshot.nextTicket < 1 ||
      !Number.isSafeInteger(snapshot.nextStop) || snapshot.nextStop < 1 ||
      !Array.isArray(snapshot.tickets) || !Array.isArray(snapshot.stops) ||
      !snapshot.receipts || typeof snapshot.receipts !== 'object' || Array.isArray(snapshot.receipts)) {
    throw new Error('无法读取预约档案格式');
  }
  verifyState(snapshot);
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

  constructor(state, save) {
    this.#snapshot = state;
    this.save = save;
  }

  static async open(path, save = saveSnapshot) {
    let state;
    try {
      state = JSON.parse(await readFile(path, 'utf8'));
      validate(state);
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

  transact(actor, request, signature, apply) {
    const commit = this.#pending.then(async () => {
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
    });
    this.#pending = commit.catch(() => {});
    return commit;
  }
}
