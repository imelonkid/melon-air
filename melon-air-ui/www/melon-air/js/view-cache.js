// One in-memory cache per login. Store confirmed view values, never DOM,
// draft forms or RPC results containing credentials. The router aborts the signal when a page leaves.
export class ViewCache {
  #reads = new Map();
  #writes = new Map();
  #boot;
  #card;
  #epoch = 0;

  get epoch() { return this.#epoch; }

  // Serialize reads behind mutations, including across page remounts.
  beginWrite(key) {
    this.cancelRead(key);
    let finish;
    const done = new Promise(resolve => { finish = resolve; });
    const previous = this.#writes.get(key);
    const barrier = previous ? Promise.all([previous, done]) : done;
    this.#writes.set(key, barrier);
    barrier.then(() => {
      if (this.#writes.get(key) === barrier) this.#writes.delete(key);
    });
    return finish;
  }

  async write(key, action) {
    const finish = this.beginWrite(key);
    try { return await action(); }
    finally { finish(); }
  }

  pendingWrite(key) { return this.#writes.get(key); }

  async readAfterWrites(key, signal) {
    while (this.#writes.has(key)) await this.#writes.get(key);
    if (signal.aborted) return () => false;
    return this.beginRead(key, signal);
  }

  // A brief response has the same opaque key as a managed profile.
  observe(sim, previous, next) {
    const boot = sim?.boot_id;
    const card = sim?.card_id || sim?.current?.id;
    const reboot = (boot && this.#boot && boot !== this.#boot) ||
      (next && Number(next.info?.uptime ?? next.uptime) < Number(previous?.info?.uptime ?? previous?.uptime));
    const swapped = (card && this.#card && card !== this.#card) || (next && simChanged(previous, next));
    if (boot) this.#boot = boot;
    if (card) this.#card = card;
    return reboot ? 'boot' : swapped ? 'swap' : null;
  }

  // A manual refresh can overtake a poll even on the same mounted page.
  beginRead(key, signal) {
    const token = Symbol();
    this.#reads.set(key, token);
    return () => !signal.aborted && this.#reads.get(key) === token;
  }

  cancelRead(key) {
    this.#reads.delete(key);
  }

  clearSim() {
    this.#epoch++;
    this.cancelRead('cellStatus');
    this.cancelRead('locks');
    delete this.profiles;
    delete this.usage;
    delete this.smsSummary;
    this.simPending = true;
  }
}

// Compare what the existing status poll supplies without storing a second
// identifier. A cold swap can first appear as a reboot or a missing SIM.
export function simChanged(previous, next) {
  if (!previous) return false;
  const before = previous.info || previous;
  const after = next.info || next;
  const card = status => status.cell?.ident?.iccid || status.info?.sim?.iccid;
  return (after.uptime != null && before.uptime != null && Number(after.uptime) < Number(before.uptime)) ||
    (!!card(previous) && card(previous) !== card(next)) ||
    (before.sim?.present != null && after.sim?.present != null && before.sim.present !== after.sim.present);
}
