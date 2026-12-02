// ブラウザ内（IndexedDB）だけにファイルを保存する。サーバーには何も送らない。

export interface NoteFile {
  id: string;
  name: string;
  content: string;
  createdAt: number;
  updatedAt: number;
  /** 入っているフォルダ。null（または未設定）ならいちばん上 */
  folderId?: string | null;
}

export interface Folder {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: number;
}

const DB_NAME = 'md-editor';
const STORE = 'files';
const FOLDERS = 'folders';
type StoreName = typeof STORE | typeof FOLDERS;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      // v1: ファイルのみ / v2: フォルダを追加
      const req = indexedDB.open(DB_NAME, 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(FOLDERS)) db.createObjectStore(FOLDERS, { keyPath: 'id' });
      };
      req.onsuccess = () => {
        // 別のタブで新しい版の DB が開かれたら閉じて、相手の更新を妨げない
        req.result.onversionchange = () => req.result.close();
        resolve(req.result);
      };
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function run<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    // 書き込みはトランザクション完了まで待つ
    t.oncomplete = () => resolve(req.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const listFiles = () => run<NoteFile[]>(STORE, 'readonly', (s) => s.getAll());
export const putFile = (f: NoteFile) => run(STORE, 'readwrite', (s) => s.put(f));
export const removeFile = (id: string) => run(STORE, 'readwrite', (s) => s.delete(id));

export const listFolders = () => run<Folder[]>(FOLDERS, 'readonly', (s) => s.getAll());
export const putFolder = (f: Folder) => run(FOLDERS, 'readwrite', (s) => s.put(f));
export const removeFolder = (id: string) => run(FOLDERS, 'readwrite', (s) => s.delete(id));

export function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

/** ブラウザに「消さないで」と頼む（容量逼迫時の自動削除を防ぐ） */
export function requestPersistence() {
  navigator.storage?.persist?.().catch(() => {});
}

// ---- 設定（localStorage） ----

export type Theme = 'auto' | 'light' | 'dark';

export interface Settings {
  theme: Theme;
  vim: boolean;
  sidebar: boolean;
  outline: boolean;
  lastFileId: string | null;
  /** 閉じているフォルダの id */
  collapsed: string[];
}

const SETTINGS_KEY = 'md-editor:settings';
const defaults: Settings = { theme: 'auto', vim: false, sidebar: true, outline: true, lastFileId: null, collapsed: [] };

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return raw ? { ...defaults, ...JSON.parse(raw) } : { ...defaults };
  } catch {
    return { ...defaults };
  }
}

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    /* プライベートモード等では保存できなくても動作は続ける */
  }
}
