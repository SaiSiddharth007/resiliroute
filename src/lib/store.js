// Local persistence: settings, recent trips, offline outbox. Nothing leaves the device unless the
// driver publishes a report or turns on trip sharing.

const KEY = 'rr:v1:';
const read = (k, d) => {
  try { const v = localStorage.getItem(KEY + k); return v == null ? d : JSON.parse(v); } catch { return d; }
};
const write = (k, v) => { try { localStorage.setItem(KEY + k, JSON.stringify(v)); } catch {} };

function deviceId() {
  let id = read('device', null);
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
    write('device', id);
  }
  return id;
}

const DEFAULT_SETTINGS = {
  vehicle: 'truck',
  weightT: 16,
  cargo: 'general',
  safety: 0.6,
  fuelPrice: 92,
  voice: true,
  shareTrips: true,
  deadmanMin: 25,
  emergencyPhone: '',
  driverName: '',
  vehicleNo: '',
  theme: 'auto',
};

export const store = {
  device: deviceId(),
  settings: { ...DEFAULT_SETTINGS, ...read('settings', {}) },
  saveSettings(patch) {
    Object.assign(this.settings, patch);
    write('settings', this.settings);
  },
  recents() { return read('recents', []); },
  addRecent(trip) {
    const list = this.recents().filter((t) => !(t.from.label === trip.from.label && t.to.label === trip.to.label));
    list.unshift({ ...trip, at: Date.now() });
    write('recents', list.slice(0, 6));
  },
  get(k, d) { return read(k, d); },
  set(k, v) { write(k, v); },
  outbox() { return read('outbox', []); },
  setOutbox(v) { write('outbox', v); },
  myReports() { return read('myreports', []); },
  addMyReport(id) { write('myreports', [id, ...this.myReports()].slice(0, 100)); },
};
