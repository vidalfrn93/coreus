// Fuera de un Artifact de Claude.ai, `window.storage` no existe — la app entera (autoguardado,
// "Guardar para el equipo", Modo Bailarín) lo usa asumiendo esta forma exacta:
//   get(key, shared)    -> {key, value, shared}   | lanza si no existe
//   set(key, value, shared) -> {key, value, shared}
//   delete(key, shared) -> {key, deleted, shared}
//   list(prefix, shared) -> {keys, prefix, shared}
//
// Este polyfill respeta ese contrato guardando en IndexedDB (en iPad/Android permite cientos de MB,
// así la canción y varias piezas entran sin problema). Si IndexedDB no está disponible, usa
// localStorage (~5MB). Los datos viejos que estaban en localStorage se migran solos la primera vez.
//
// LÍMITE IMPORTANTE: todo esto es por navegador/dispositivo. "shared: true" acá NO significa
// "lo ven los demás del equipo" como en un Artifact — solo separa el namespace para no chocar
// con el autoguardado personal. Para compartir datos entre dispositivos hace falta un backend
// real (ver supabaseStorageAdapter.example.js al lado de este archivo).

const DB_NAME = 'coreus';
const STORE = 'kv';

function nsKey(key, shared) {
  return (shared ? 'cs_shared:' : 'cs_personal:') + key;
}

let dbPromise = null;
function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch (e) {
      resolve(null);
    }
  });
  return dbPromise;
}

function idbReq(db, mode, fn) {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(STORE, mode);
      const r = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(r && 'result' in r ? r.result : undefined);
      tx.onerror = () => reject(tx.error || new Error('IndexedDB error'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB abort'));
    } catch (e) {
      reject(e);
    }
  });
}

function lsGet(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
function lsRemove(k) { try { window.localStorage.removeItem(k); } catch (e) { /* nada */ } }
function lsKeys() {
  const out = [];
  try { for (let i = 0; i < window.localStorage.length; i++) { const k = window.localStorage.key(i); if (k) out.push(k); } } catch (e) { /* nada */ }
  return out;
}

const QUOTA_MSG = 'No hay espacio suficiente en el almacenamiento del dispositivo para guardar esto.';

function installStoragePolyfill() {
  if (typeof window === 'undefined') return;
  if (window.storage && window.storage.__isRealArtifactStorage) return; // no pisar el real si algún día corre embebido

  window.storage = {
    __isPolyfill: true,

    async get(key, shared = false) {
      const k = nsKey(key, shared);
      const db = await openDB();
      if (db) {
        const v = await idbReq(db, 'readonly', (s) => s.get(k)).catch(() => undefined);
        if (typeof v === 'string') return { key, value: v, shared };
        // Migración: dato viejo en localStorage -> IndexedDB
        const legacy = lsGet(k);
        if (legacy !== null) {
          try { await idbReq(db, 'readwrite', (s) => s.put(legacy, k)); lsRemove(k); } catch (e) { /* queda en localStorage */ }
          return { key, value: legacy, shared };
        }
        throw new Error(`Key not found: ${key}`);
      }
      const raw = lsGet(k);
      if (raw === null) throw new Error(`Key not found: ${key}`);
      return { key, value: raw, shared };
    },

    async set(key, value, shared = false) {
      const k = nsKey(key, shared);
      const db = await openDB();
      if (db) {
        try {
          await idbReq(db, 'readwrite', (s) => s.put(String(value), k));
          lsRemove(k); // que no quede una copia vieja duplicada
          return { key, value, shared };
        } catch (e) {
          // si IndexedDB falla, probamos localStorage antes de rendirnos
        }
      }
      try {
        window.localStorage.setItem(k, value);
      } catch (e) {
        throw new Error(QUOTA_MSG);
      }
      return { key, value, shared };
    },

    async delete(key, shared = false) {
      const k = nsKey(key, shared);
      let existed = lsGet(k) !== null;
      lsRemove(k);
      const db = await openDB();
      if (db) {
        const v = await idbReq(db, 'readonly', (s) => s.get(k)).catch(() => undefined);
        if (v !== undefined) existed = true;
        await idbReq(db, 'readwrite', (s) => s.delete(k)).catch(() => {});
      }
      return { key, deleted: existed, shared };
    },

    async list(prefix = '', shared = false) {
      const nsPrefix = nsKey(prefix, shared);
      const stripLen = (shared ? 'cs_shared:' : 'cs_personal:').length;
      const set = new Set();
      for (const k of lsKeys()) if (k.startsWith(nsPrefix)) set.add(k.slice(stripLen));
      const db = await openDB();
      if (db) {
        const all = await idbReq(db, 'readonly', (s) => s.getAllKeys()).catch(() => []);
        for (const k of all || []) if (typeof k === 'string' && k.startsWith(nsPrefix)) set.add(k.slice(stripLen));
      }
      return { keys: [...set], prefix, shared };
    },
  };

  // Pedirle al navegador que no borre los datos por falta de espacio (si lo permite).
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) { /* nada */ }
}

installStoragePolyfill();

export default installStoragePolyfill;
