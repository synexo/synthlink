'use strict';

// SPDX-License-Identifier: GPL-3.0-or-later
//
// public/gdrive.js — optional preference sync through the user's OWN Google Drive.
//
// The server stores nothing: the browser writes one JSON file to the visitor's
// hidden `appDataFolder`, scope `drive.appdata` only (no identity, and
// non-sensitive, so no app verification). The Google script loads only when
// the control is pressed. A classic script, also required by gdrivetest.js.

(function (root) {

const GIS_SRC = 'https://accounts.google.com/gsi/client';
const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const FILES = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FILENAME = 'synthlink-prefs.json';
const TOKEN_KEY = 'synthlink.gdrive.token';

// Private windows and blocked site data throw on access; no storage just means
// a token per page load, which is how this worked before.
function defaultStorage() {
  try { return root.sessionStorage || null; } catch (_) { return null; }
}

/**
 * A promise over the GIS TOKEN client: the code model needs a backend holding
 * a secret. The token stays in this tab's sessionStorage until it expires, so a
 * reload needs no popup (one outside a click is blocked).
 */
class GDrive {
  constructor(opts) {
    opts = opts || {};
    this.clientId = opts.clientId || '';
    this.token = null;
    this.tokenExp = 0;
    this._client = null;
    this._store = opts.storage !== undefined ? opts.storage : defaultStorage();
    // Seams, so the merge rules are testable in Node with no network.
    this._loadScript = opts.loadScript || defaultLoadScript;
    this._fetch = opts.fetch || ((...a) => root.fetch(...a));
    this._now = opts.now || (() => Date.now());
    this._gis = opts.gis || null;          // injected google.accounts.oauth2
    this._restoreToken();
  }

  _restoreToken() {
    try {
      const j = this._store && JSON.parse(this._store.getItem(TOKEN_KEY) || 'null');
      if (j && j.token && Number(j.exp) > this._now()) { this.token = j.token; this.tokenExp = Number(j.exp); }
    } catch (_) {}
  }
  _saveToken() {
    try {
      if (!this._store) return;
      if (this.token) this._store.setItem(TOKEN_KEY, JSON.stringify({ token: this.token, exp: this.tokenExp }));
      else this._store.removeItem(TOKEN_KEY);
    } catch (_) {}
  }

  get configured() { return !!this.clientId; }
  get signedIn() { return !!this.token && this._now() < this.tokenExp; }

  async _tokenClient() {
    if (this._client) return this._client;
    const gis = this._gis || (await this._loadScript(GIS_SRC),
                              root.google && root.google.accounts && root.google.accounts.oauth2);
    if (!gis) throw new Error('Google sign-in is unavailable');
    this._client = gis;
    return gis;
  }

  /** Ask for a token; non-interactive on load fails quietly back to "sign in". */
  authorize(interactive) {
    return this._tokenClient().then((gis) => new Promise((resolve, reject) => {
      const client = gis.initTokenClient({
        client_id: this.clientId,
        scope: SCOPE,
        prompt: interactive ? '' : 'none',
        callback: (resp) => {
          if (!resp || !resp.access_token) return reject(new Error(resp && resp.error || 'no token'));
          this.token = resp.access_token;
          // A minute of slack so a request started just under the wire does not
          // land just over it.
          this.tokenExp = this._now() + ((Number(resp.expires_in) || 3600) - 60) * 1000;
          this._saveToken();
          resolve(this.token);
        },
        error_callback: (err) => reject(new Error((err && err.type) || 'sign-in failed')),
      });
      client.requestAccessToken();
    }));
  }

  signOut() {
    this.token = null; this.tokenExp = 0;
    this._saveToken();
  }

  _headers(extra) {
    return Object.assign({ Authorization: `Bearer ${this.token}` }, extra || {});
  }

  /** The prefs file's id, or null. Created lazily by save(). */
  async _findId() {
    if (this._id) return this._id;
    const url = `${FILES}?spaces=appDataFolder&fields=files(id,name)`
              + `&q=${encodeURIComponent(`name='${FILENAME}'`)}`;
    const r = await this._fetch(url, { headers: this._headers() });
    if (!r.ok) throw new Error(`Drive list failed (${r.status})`);
    const j = await r.json();
    this._id = (j.files && j.files[0] && j.files[0].id) || null;
    return this._id;
  }

  /** @returns {Promise<object|null>} the stored blob, or null if there is none. */
  async load() {
    const id = await this._findId();
    if (!id) return null;
    const r = await this._fetch(`${FILES}/${id}?alt=media`, { headers: this._headers() });
    if (r.status === 404) { this._id = null; return null; }
    if (!r.ok) throw new Error(`Drive read failed (${r.status})`);
    // The etag is what makes a concurrent write from another device detectable
    // rather than silently overwritten.
    this._etag = r.headers && r.headers.get ? r.headers.get('etag') : null;
    return r.json();
  }

  async save(blob) {
    const body = JSON.stringify(blob);
    const id = await this._findId();
    if (id) {
      const r = await this._fetch(`${UPLOAD}/${id}?uploadType=media`, {
        method: 'PATCH',
        headers: this._headers(Object.assign(
          { 'Content-Type': 'application/json' },
          this._etag ? { 'If-Match': this._etag } : {})),
        body,
      });
      // 412: another device wrote since we read; the caller re-reads and re-merges.
      if (r.status === 412) return { conflict: true };
      if (!r.ok) throw new Error(`Drive write failed (${r.status})`);
      this._etag = r.headers && r.headers.get ? r.headers.get('etag') : null;
      return { ok: true };
    }
    const meta = { name: FILENAME, parents: ['appDataFolder'] };
    const boundary = 'sl' + Math.random().toString(36).slice(2);
    const multipart =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(meta)}\r\n--${boundary}\r\n` +
      `Content-Type: application/json\r\n\r\n${body}\r\n--${boundary}--`;
    const r = await this._fetch(`${UPLOAD}?uploadType=multipart&fields=id`, {
      method: 'POST',
      headers: this._headers({ 'Content-Type': `multipart/related; boundary=${boundary}` }),
      body: multipart,
    });
    if (!r.ok) throw new Error(`Drive create failed (${r.status})`);
    const j = await r.json();
    this._id = j.id;
    this._etag = null;
    return { ok: true, created: true };
  }
}

function defaultLoadScript(src) {
  return new Promise((resolve, reject) => {
    const have = root.document.querySelector(`script[src="${src}"]`);
    if (have) { if (have.dataset.loaded) resolve(); else have.addEventListener('load', () => resolve()); return; }
    const el = root.document.createElement('script');
    el.src = src; el.async = true; el.defer = true;
    el.addEventListener('load', () => { el.dataset.loaded = '1'; resolve(); });
    el.addEventListener('error', () => reject(new Error('could not reach Google')));
    root.document.head.appendChild(el);
  });
}

// ─── The merge ─────────────────────────────────────────────────────────────
// Pure, so it can be re-run after a conflict. Favourites merge three-way
// against `base`, the keys at the last sync: local-only and remote-only keys
// are added since then and kept, base-but-not-local was deleted here. With no
// base it is additive, so nothing is lost (a deletion may come back). Scalars
// are last-writer-wins by timestamp.
function mergePrefs(local, remote, baseKeys) {
  local = local || {}; remote = remote || {};
  const out = {};
  const lTime = Number(local.syncedAt) || 0;
  const rTime = Number(remote.syncedAt) || 0;
  const newer = rTime > lTime ? remote : local;
  const older = rTime > lTime ? local : remote;
  for (const k of Object.keys(older)) if (k !== 'favorites') out[k] = older[k];
  for (const k of Object.keys(newer)) if (k !== 'favorites') out[k] = newer[k];

  const lf = Array.isArray(local.favorites) ? local.favorites : [];
  const rf = Array.isArray(remote.favorites) ? remote.favorites : [];
  const key = (f) => `${String(f.host || '').trim().toLowerCase()}:${f.port || 23}`;
  const base = baseKeys && baseKeys.length ? new Set(baseKeys) : null;

  const merged = new Map();
  for (const f of rf) merged.set(key(f), f);
  for (const f of lf) {
    const k = key(f);
    // Never lose a local favourite; the earliest `added` wins.
    const have = merged.get(k);
    if (!have) merged.set(k, f);
    else if (f.added && (!have.added || f.added < have.added)) merged.set(k, Object.assign({}, have, { added: f.added }));
  }
  if (base) {
    const here = new Set(lf.map(key));
    for (const k of base) if (!here.has(k)) merged.delete(k);
  }
  out.favorites = Array.from(merged.values());
  return out;
}

const API = { GDrive, mergePrefs, SCOPE, FILENAME, GIS_SRC };
if (typeof window !== 'undefined') window.GDrive = API;
if (typeof module !== 'undefined' && module.exports) module.exports = API;

})(typeof globalThis !== 'undefined' ? globalThis : this);
