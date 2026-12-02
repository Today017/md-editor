import 'katex/dist/katex.min.css';
import './style.css';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { Vim } from '@replit/codemirror-vim';
import { baseExtensions, vimCompartment, vimExtension } from './editor';
import { insertTable } from './table';
import {
  listFiles,
  putFile,
  removeFile,
  listFolders,
  putFolder,
  removeFolder,
  newId,
  loadSettings,
  saveSettings,
  requestPersistence,
  type NoteFile,
  type Folder,
} from './storage';
import { ancestry, childFiles, childFolders, folderPath, parentOf, subtree, uniqueName, type FolderId } from './folders';
import { icons } from './icons';
import { WELCOME, WELCOME_NAME } from './welcome';
import { extractHeadings, type Heading } from './outline';
import { syntaxTree } from '@codemirror/language';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? '⌘' : 'Ctrl+';

const settings = loadSettings();
let files: NoteFile[] = [];
let folders: Folder[] = [];
let current: NoteFile | null = null;
const states = new Map<string, EditorState>(); // ファイルごとの編集状態（undo 履歴を保持）
const dirty = new Set<string>();
let saveTimer: number | undefined;

// ---------- 保存 ----------

const statusEl = $('status');
function setStatus(text: string) {
  statusEl.textContent = text;
}

function scheduleSave() {
  if (!current) return;
  dirty.add(current.id);
  setStatus('編集中…');
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(flush, 400);
}

async function flush() {
  clearTimeout(saveTimer);
  const ids = [...dirty];
  dirty.clear();
  try {
    await Promise.all(
      ids.map((id) => {
        const f = files.find((x) => x.id === id);
        return f ? putFile(f) : undefined;
      }),
    );
    if (dirty.size === 0) setStatus('保存済み');
  } catch (e) {
    ids.forEach((id) => dirty.add(id));
    setStatus('保存に失敗しました');
    console.error(e);
  }
}

// ---------- エディタ ----------

const extensions = () =>
  baseExtensions(settings.vim, {
    onChange(state) {
      if (!current) return;
      current.content = state.doc.toString();
      current.updatedAt = Date.now();
      scheduleSave();
    },
    onUpdate(u) {
      if (u.docChanged || syntaxTree(u.state) !== syntaxTree(u.startState)) scheduleOutline();
      else if (u.geometryChanged || u.viewportChanged) markActiveHeading();
    },
  });

const view = new EditorView({ parent: $('editor'), state: EditorState.create({ doc: '', extensions: extensions() }) });
if (import.meta.env.DEV) (window as unknown as { __view: EditorView }).__view = view;

Vim.defineEx('write', 'w', () => {
  flush();
});

function stateFor(f: NoteFile): EditorState {
  let s = states.get(f.id);
  if (!s) {
    s = EditorState.create({ doc: f.content, extensions: extensions() });
    states.set(f.id, s);
  }
  return s;
}

function openFile(f: NoteFile, focus = true) {
  if (current) states.set(current.id, view.state);
  current = f;
  view.setState(stateFor(f));
  // 保存されていた状態が別の Vim 設定で作られていても、現在の設定に合わせる
  view.dispatch({ effects: vimCompartment.reconfigure(vimExtension(settings.vim)) });
  settings.lastFileId = f.id;
  saveSettings(settings);
  closeOverlaySidebar();
  expand(parentOf(f));
  showPath();
  nameInput.value = f.name;
  renderOutline();
  document.title = `${f.name} – Markdown Notes`;
  renderList();
  if (focus) view.focus();
}

// ---------- ファイル・フォルダ操作 ----------

/** 新しいファイルを作る場所: 今開いているファイルと同じフォルダ */
const currentFolder = (): FolderId => (current ? parentOf(current) : null);

const namesIn = (folderId: FolderId) => childFiles(files, folderId).map((f) => f.name);

async function createFile(name = '無題', content = '', editName = true, folderId: FolderId = currentFolder()) {
  const now = Date.now();
  const f: NoteFile = { id: newId(), name: uniqueName(namesIn(folderId), name), content, createdAt: now, updatedAt: now, folderId };
  files.push(f);
  expand(folderId);
  openFile(f, !editName);
  if (editName) {
    nameInput.focus();
    nameInput.select();
  }
  await putFile(f);
  return f;
}

async function renameFile(f: NoteFile, name: string) {
  name = name.trim();
  if (!name || name === f.name) {
    nameInput.value = f.name;
    return;
  }
  f.name = name;
  f.updatedAt = Date.now();
  await putFile(f);
  if (f === current) document.title = `${f.name} – Markdown Notes`;
  renderList();
}

/** 削除などで今のファイルがなくなったときに、別のファイルを開く */
async function openFallback() {
  current = null;
  const next = [...files].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (next) openFile(next);
  else await createFile('無題', '', false, null);
}

async function deleteFile(f: NoteFile) {
  if (!confirm(`「${f.name}」を削除しますか？\nこの操作は取り消せません。`)) return;
  await removeFile(f.id);
  files = files.filter((x) => x !== f);
  states.delete(f.id);
  dirty.delete(f.id);
  if (current === f) await openFallback();
  else renderList();
}

async function moveFile(f: NoteFile, folderId: FolderId) {
  if (parentOf(f) === folderId) return;
  f.folderId = folderId;
  // 移動先に同じ名前があれば番号を付ける
  f.name = uniqueName(
    childFiles(files, folderId)
      .filter((x) => x !== f)
      .map((x) => x.name),
    f.name,
  );
  await putFile(f);
  expand(folderId);
  if (f === current) showPath();
  renderList();
}

async function createFolder(parentId: FolderId) {
  const folder: Folder = {
    id: newId(),
    name: uniqueName(
      childFolders(folders, parentId).map((x) => x.name),
      '新しいフォルダ',
    ),
    parentId,
    createdAt: Date.now(),
  };
  folders.push(folder);
  expand(parentId);
  renderList();
  startFolderRename(folder);
  await putFolder(folder);
}

async function renameFolder(folder: Folder, name: string) {
  name = name.trim();
  if (name && name !== folder.name) {
    folder.name = name;
    await putFolder(folder);
    if (current) showPath();
  }
  renderList();
}

async function moveFolder(folder: Folder, parentId: FolderId) {
  if (folder.parentId === parentId || (parentId && subtree(folders, folder.id).has(parentId))) return;
  folder.parentId = parentId;
  folder.name = uniqueName(
    childFolders(folders, parentId)
      .filter((x) => x !== folder)
      .map((x) => x.name),
    folder.name,
  );
  await putFolder(folder);
  expand(parentId);
  if (current) showPath();
  renderList();
}

async function deleteFolder(folder: Folder) {
  const ids = subtree(folders, folder.id);
  const inside = files.filter((f) => f.folderId && ids.has(f.folderId));
  const msg = inside.length
    ? `フォルダ「${folder.name}」と、中にある ${inside.length} 個のファイルを削除しますか？\nこの操作は取り消せません。`
    : `フォルダ「${folder.name}」を削除しますか？`;
  if (!confirm(msg)) return;
  await Promise.all([...inside.map((f) => removeFile(f.id)), ...[...ids].map((id) => removeFolder(id))]);
  for (const f of inside) {
    states.delete(f.id);
    dirty.delete(f.id);
  }
  files = files.filter((f) => !inside.includes(f));
  folders = folders.filter((f) => !ids.has(f.id));
  settings.collapsed = settings.collapsed.filter((id) => !ids.has(id));
  saveSettings(settings);
  if (current && inside.includes(current)) await openFallback();
  else renderList();
}

function downloadCurrent() {
  if (!current) return;
  const blob = new Blob([current.content], { type: 'text/markdown;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${current.name.replace(/[\\/:*?"<>|]/g, '_')}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function importFiles(list: FileList | File[], folderId: FolderId = currentFolder()) {
  let last: NoteFile | null = null;
  for (const file of Array.from(list)) {
    if (!/\.(md|markdown|txt)$/i.test(file.name) && !/^text\//.test(file.type)) continue;
    const content = await file.text();
    const name = file.name.replace(/\.(md|markdown|txt)$/i, '');
    last = await createFile(name, content, false, folderId);
  }
  if (last) openFile(last);
}

// ---------- サイドバー（フォルダのツリー） ----------

const listEl = $('file-list');
const isCollapsed = (id: string) => settings.collapsed.includes(id);

function setCollapsed(id: string, closed: boolean) {
  settings.collapsed = settings.collapsed.filter((x) => x !== id);
  if (closed) settings.collapsed.push(id);
  saveSettings(settings);
}

/** フォルダ（と、その親すべて）を開いた状態にする */
function expand(id: FolderId) {
  const ids = new Set(ancestry(folders, id).map((f) => f.id));
  if (!settings.collapsed.some((x) => ids.has(x))) return;
  settings.collapsed = settings.collapsed.filter((x) => !ids.has(x));
  saveSettings(settings);
}

/** トップバーのファイル名の前に、入っているフォルダを表示する */
const pathEl = $('file-path');
function showPath() {
  const path = current ? folderPath(folders, parentOf(current)) : '';
  pathEl.textContent = path ? `${path} /` : '';
  pathEl.title = path;
}

const INDENT = 14;
let renamingFolder: string | null = null;

function row(depth: number, kind: 'file' | 'folder', id: string) {
  const li = document.createElement('li');
  li.className = kind;
  li.dataset.kind = kind;
  li.dataset.id = id;
  li.draggable = true;
  li.style.paddingLeft = `${6 + depth * INDENT}px`;
  return li;
}

function moreButton(onClick: (btn: HTMLElement) => void) {
  const b = document.createElement('button');
  b.className = 'icon-btn more';
  b.title = 'メニュー';
  b.innerHTML = icons.more;
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick(b);
  });
  return b;
}

function renderFolderRow(folder: Folder, depth: number) {
  const open = !isCollapsed(folder.id);
  const li = row(depth, 'folder', folder.id);
  if (!open) li.classList.add('collapsed');
  li.title = folder.name;
  const chev = document.createElement('span');
  chev.className = 'chev';
  chev.innerHTML = icons.chevron;
  const ic = document.createElement('span');
  ic.className = 'ic';
  ic.innerHTML = icons.folder;
  li.append(chev, ic);
  if (renamingFolder === folder.id) {
    const input = document.createElement('input');
    input.className = 'rename';
    input.value = folder.name;
    let done = false;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      renamingFolder = null;
      if (save) renameFolder(folder, input.value);
      else renderList();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.isComposing) finish(true);
      else if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('click', (e) => e.stopPropagation());
    li.draggable = false;
    li.append(input);
    queueMicrotask(() => {
      input.focus();
      input.select();
    });
  } else {
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = folder.name;
    li.append(name, moreButton((b) => folderMenu(folder, b)));
  }
  li.addEventListener('click', () => {
    if (renamingFolder === folder.id) return;
    setCollapsed(folder.id, open);
    renderList();
  });
  li.addEventListener('dblclick', (e) => {
    e.preventDefault();
    startFolderRename(folder);
  });
  li.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    folderMenu(folder, e);
  });
  listEl.appendChild(li);
  if (open) renderLevel(folder.id, depth + 1);
}

function renderFileRow(f: NoteFile, depth: number) {
  const li = row(depth, 'file', f.id);
  if (f === current) li.classList.add('active');
  li.title = f.name;
  const ic = document.createElement('span');
  ic.className = 'ic';
  ic.innerHTML = icons.file;
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = f.name;
  li.append(ic, name, moreButton((b) => fileMenu(f, b)));
  li.addEventListener('click', () => openFile(f));
  li.addEventListener('dblclick', () => {
    nameInput.focus();
    nameInput.select();
  });
  li.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    fileMenu(f, e);
  });
  listEl.appendChild(li);
}

function renderLevel(parentId: FolderId, depth: number) {
  for (const folder of childFolders(folders, parentId)) renderFolderRow(folder, depth);
  for (const f of childFiles(files, parentId)) renderFileRow(f, depth);
}

function renderList() {
  listEl.innerHTML = '';
  renderLevel(null, 0);
  listEl.querySelector('li.active')?.scrollIntoView({ block: 'nearest' });
}

function startFolderRename(folder: Folder) {
  renamingFolder = folder.id;
  renderList();
}

// ---- 右クリック / … メニュー ----

type MenuItem = { label: string; icon: string; run: () => void; danger?: boolean } | 'sep';

function showMenu(items: MenuItem[], at: MouseEvent | HTMLElement) {
  closePopups();
  const pop = document.createElement('div');
  pop.className = 'popup menu';
  for (const it of items) {
    if (it === 'sep') {
      pop.appendChild(document.createElement('hr'));
      continue;
    }
    const b = document.createElement('button');
    b.className = it.danger ? 'danger' : '';
    b.innerHTML = `${it.icon}<span></span>`;
    b.querySelector('span')!.textContent = it.label;
    b.addEventListener('click', () => {
      closePopups();
      it.run();
    });
    pop.appendChild(b);
  }
  document.body.appendChild(pop);
  let x: number, y: number;
  if (at instanceof MouseEvent) {
    x = at.clientX;
    y = at.clientY;
  } else {
    const r = at.getBoundingClientRect();
    x = r.left;
    y = r.bottom + 4;
  }
  // 画面からはみ出さないように寄せる
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  pop.style.left = `${Math.max(8, Math.min(x, window.innerWidth - w - 8))}px`;
  pop.style.top = `${Math.max(8, Math.min(y, window.innerHeight - h - 8))}px`;
}

function folderMenu(folder: Folder, at: MouseEvent | HTMLElement) {
  showMenu(
    [
      { label: '新規ファイル', icon: icons.plus, run: () => createFile('無題', '', true, folder.id) },
      { label: '新規フォルダ', icon: icons.folderPlus, run: () => createFolder(folder.id) },
      'sep',
      { label: '名前を変更', icon: icons.pencil, run: () => startFolderRename(folder) },
      { label: '移動…', icon: icons.move, run: () => showMovePicker({ kind: 'folder', item: folder }) },
      'sep',
      { label: '削除', icon: icons.trash, danger: true, run: () => deleteFolder(folder) },
    ],
    at,
  );
}

function fileMenu(f: NoteFile, at: MouseEvent | HTMLElement) {
  showMenu(
    [
      {
        label: '名前を変更',
        icon: icons.pencil,
        run: () => {
          openFile(f, false);
          nameInput.focus();
          nameInput.select();
        },
      },
      { label: '移動…', icon: icons.move, run: () => showMovePicker({ kind: 'file', item: f }) },
      'sep',
      { label: '削除', icon: icons.trash, danger: true, run: () => deleteFile(f) },
    ],
    at,
  );
}

function rootMenu(e: MouseEvent) {
  showMenu(
    [
      { label: '新規ファイル', icon: icons.plus, run: () => createFile('無題', '', true, null) },
      { label: '新規フォルダ', icon: icons.folderPlus, run: () => createFolder(null) },
    ],
    e,
  );
}

type Movable = { kind: 'file'; item: NoteFile } | { kind: 'folder'; item: Folder };

/** 移動先のフォルダを選ぶ（ドラッグできないタッチ操作でも移動できるように） */
function showMovePicker(m: Movable) {
  const el = document.createElement('div');
  const title = document.createElement('h2');
  title.textContent = `「${m.item.name}」の移動先`;
  const ul = document.createElement('ul');
  ul.className = 'move-list';
  const here: FolderId = m.kind === 'file' ? parentOf(m.item) : m.item.parentId;
  const banned = m.kind === 'folder' ? subtree(folders, m.item.id) : new Set<string>();
  const add = (id: FolderId, label: string, depth: number) => {
    const li = document.createElement('li');
    li.innerHTML = `${icons.folder}<span></span>`;
    li.querySelector('span')!.textContent = id === here ? `${label}（現在の場所）` : label;
    li.style.paddingLeft = `${10 + depth * INDENT}px`;
    if (id === here) li.classList.add('current');
    else
      li.addEventListener('click', () => {
        closePopups();
        if (m.kind === 'file') moveFile(m.item, id);
        else moveFolder(m.item, id);
      });
    ul.appendChild(li);
  };
  add(null, 'いちばん上', 0);
  const walk = (parentId: FolderId, depth: number) => {
    for (const f of childFolders(folders, parentId)) {
      if (banned.has(f.id)) continue;
      add(f.id, f.name, depth);
      walk(f.id, depth + 1);
    }
  };
  walk(null, 1);
  el.append(title, ul);
  modal(el, 'move');
}

// ---- ドラッグ & ドロップで移動（OS から .md を落とすとそのフォルダに読み込む） ----

let dragging: Movable | null = null;

/** ドロップ先のフォルダ。フォルダ行ならそのフォルダ、ファイル行ならそのファイルがあるフォルダ、余白ならいちばん上 */
function dropTarget(e: DragEvent): { id: FolderId; el: HTMLElement } {
  const li = (e.target as HTMLElement).closest<HTMLElement>('#file-list li');
  if (li?.dataset.kind === 'folder') return { id: li.dataset.id!, el: li };
  if (li?.dataset.kind === 'file') {
    const f = files.find((x) => x.id === li.dataset.id);
    const id = f ? parentOf(f) : null;
    const el = id ? listEl.querySelector<HTMLElement>(`li.folder[data-id="${id}"]`) : null;
    return { id, el: el ?? listEl };
  }
  return { id: null, el: listEl };
}

function canDrop(id: FolderId): boolean {
  if (!dragging) return true; // 外部のファイル
  if (dragging.kind === 'file') return parentOf(dragging.item) !== id;
  return dragging.item.parentId !== id && !(id && subtree(folders, dragging.item.id).has(id));
}

function clearDropMarks() {
  document.querySelectorAll('.drop-target').forEach((el) => el.classList.remove('drop-target'));
}

listEl.addEventListener('dragstart', (e) => {
  const li = (e.target as HTMLElement).closest<HTMLElement>('li');
  if (!li) return;
  const id = li.dataset.id;
  if (li.dataset.kind === 'file') {
    const item = files.find((f) => f.id === id);
    if (item) dragging = { kind: 'file', item };
  } else {
    const item = folders.find((f) => f.id === id);
    if (item) dragging = { kind: 'folder', item };
  }
  e.dataTransfer!.effectAllowed = 'move';
  e.dataTransfer!.setData('text/plain', li.title);
  li.classList.add('dragging');
});
listEl.addEventListener('dragend', () => {
  dragging = null;
  clearDropMarks();
  listEl.querySelectorAll('.dragging').forEach((el) => el.classList.remove('dragging'));
});
listEl.addEventListener('dragover', (e) => {
  if (!dragging && !e.dataTransfer?.types.includes('Files')) return;
  const t = dropTarget(e);
  clearDropMarks();
  if (!canDrop(t.id)) {
    e.dataTransfer!.dropEffect = 'none';
    return;
  }
  e.preventDefault();
  e.dataTransfer!.dropEffect = dragging ? 'move' : 'copy';
  t.el.classList.add('drop-target');
});
listEl.addEventListener('dragleave', (e) => {
  if (!listEl.contains(e.relatedTarget as Node)) clearDropMarks();
});
listEl.addEventListener('drop', (e) => {
  e.preventDefault();
  clearDropMarks();
  const t = dropTarget(e);
  const d = dragging;
  dragging = null;
  if (d && canDrop(t.id)) {
    if (d.kind === 'file') moveFile(d.item, t.id);
    else moveFolder(d.item, t.id);
  } else if (!d && e.dataTransfer?.files.length) importFiles(e.dataTransfer.files, t.id);
});
listEl.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  rootMenu(e);
});

const narrow = window.matchMedia('(max-width: 720px)');
function applySidebar() {
  document.body.classList.toggle('sidebar-hidden', !settings.sidebar);
}
function closeOverlaySidebar() {
  document.body.classList.remove('sidebar-open');
}
function toggleSidebar() {
  if (narrow.matches) {
    // 狭い画面: 一時的に重ねて表示するだけ（設定は変えない）
    document.body.classList.toggle('sidebar-open');
    return;
  }
  settings.sidebar = !settings.sidebar;
  saveSettings(settings);
  applySidebar();
}
narrow.addEventListener('change', closeOverlaySidebar);
// 重ねて表示中にサイドバーの外を触ったら閉じる
document.addEventListener('mousedown', (e) => {
  const t = e.target as HTMLElement;
  if (document.body.classList.contains('sidebar-open') && !t.closest('#sidebar, #toggle-sidebar, .popup, .modal-backdrop')) closeOverlaySidebar();
});

// ---------- アウトライン（右パネル） ----------

const outlineList = $('outline-list');
let headings: Heading[] = [];
let outlineTimer: number | undefined;

function scheduleOutline() {
  clearTimeout(outlineTimer);
  outlineTimer = window.setTimeout(renderOutline, 150);
}

function renderOutline() {
  headings = extractHeadings(view.state);
  outlineList.innerHTML = '';
  if (!headings.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = '見出しがありません';
    outlineList.appendChild(li);
    return;
  }
  const minLevel = Math.min(...headings.map((h) => h.level));
  headings.forEach((h, i) => {
    const li = document.createElement('li');
    li.textContent = h.text;
    li.title = h.text;
    li.dataset.index = String(i);
    li.className = `lv${h.level}`;
    li.style.paddingLeft = `${10 + (h.level - minLevel) * 14}px`;
    li.addEventListener('mousedown', (e) => e.preventDefault());
    li.addEventListener('click', () => jumpTo(headings[i]));
    outlineList.appendChild(li);
  });
  markActiveHeading();
}

function jumpTo(h: Heading) {
  view.dispatch({ selection: { anchor: h.from }, effects: EditorView.scrollIntoView(h.from, { y: 'start', yMargin: 24 }) });
  view.focus();
  closeOverlayOutline();
}

/** 画面の上端付近にある見出しを強調する */
function markActiveHeading() {
  if (!headings.length) return;
  const top = view.lineBlockAtHeight(view.scrollDOM.scrollTop + 40).from;
  let active = 0;
  for (let i = 0; i < headings.length; i++) if (headings[i].from <= top) active = i;
  outlineList.querySelectorAll('li.active').forEach((el) => el.classList.remove('active'));
  const el = outlineList.querySelector(`li[data-index="${active}"]`);
  el?.classList.add('active');
}
view.scrollDOM.addEventListener('scroll', () => requestAnimationFrame(markActiveHeading), { passive: true });

function applyOutline() {
  document.body.classList.toggle('outline-hidden', !settings.outline);
}
function closeOverlayOutline() {
  document.body.classList.remove('outline-open');
}
function toggleOutline() {
  if (narrow.matches) {
    document.body.classList.toggle('outline-open');
    return;
  }
  settings.outline = !settings.outline;
  saveSettings(settings);
  applyOutline();
}
narrow.addEventListener('change', closeOverlayOutline);
document.addEventListener('mousedown', (e) => {
  const t = e.target as HTMLElement;
  if (document.body.classList.contains('outline-open') && !t.closest('#outline') && !t.closest('#toggle-outline')) closeOverlayOutline();
});
$('toggle-outline').innerHTML = icons.outline;
$('toggle-outline').addEventListener('click', toggleOutline);

// ---------- トップバー ----------

const nameInput = $<HTMLInputElement>('file-name');
nameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    view.focus();
  } else if (e.key === 'Escape') {
    nameInput.value = current?.name ?? '';
    view.focus();
  }
});
nameInput.addEventListener('blur', () => current && renameFile(current, nameInput.value));

const themeBtn = $('toggle-theme');
const THEME_ORDER = ['auto', 'light', 'dark'] as const;
const THEME_LABEL = { auto: '自動（OS の設定に合わせる）', light: 'ライト', dark: 'ダーク' };
function applyTheme() {
  const root = document.documentElement;
  if (settings.theme === 'auto') delete root.dataset.theme;
  else root.dataset.theme = settings.theme;
  themeBtn.innerHTML = icons[settings.theme === 'light' ? 'sun' : settings.theme === 'dark' ? 'moon' : 'auto'];
  themeBtn.title = `テーマ: ${THEME_LABEL[settings.theme]}（クリックで切り替え）`;
}
function cycleTheme() {
  settings.theme = THEME_ORDER[(THEME_ORDER.indexOf(settings.theme) + 1) % THEME_ORDER.length];
  saveSettings(settings);
  applyTheme();
}
themeBtn.addEventListener('mousedown', (e) => e.preventDefault()); // エディタのフォーカスを保つ
themeBtn.addEventListener('click', cycleTheme);

const vimBtn = $('toggle-vim');
function applyVim() {
  vimBtn.classList.toggle('on', settings.vim);
  vimBtn.setAttribute('aria-pressed', String(settings.vim));
}
function toggleVim() {
  settings.vim = !settings.vim;
  saveSettings(settings);
  view.dispatch({ effects: vimCompartment.reconfigure(vimExtension(settings.vim)) });
  applyVim();
  view.focus();
}

$('new-file').innerHTML = `${icons.plus}<span>新規ファイル</span>`;
$('new-folder').innerHTML = `${icons.folderPlus}<span>新規フォルダ</span>`;
$('toggle-sidebar').innerHTML = icons.menu;
$('insert-table').innerHTML = icons.table;
$('export-file').innerHTML = icons.download;
$('show-help').innerHTML = icons.help;
$('import-file').innerHTML = `${icons.upload}<span>インポート</span>`;

$('new-file').addEventListener('click', () => createFile());
$('new-folder').addEventListener('click', () => createFolder(currentFolder()));
$('toggle-sidebar').addEventListener('click', toggleSidebar);
$('export-file').addEventListener('click', downloadCurrent);
$('show-help').addEventListener('click', showHelp);
vimBtn.addEventListener('click', toggleVim);
const importInput = $<HTMLInputElement>('import-input');
$('import-file').addEventListener('click', () => importInput.click());
importInput.addEventListener('change', () => {
  if (importInput.files?.length) importFiles(importInput.files);
  importInput.value = '';
});

// ---------- 表の挿入ピッカー ----------

function closePopups() {
  document.querySelectorAll('.popup, .modal-backdrop').forEach((el) => el.remove());
}

$('insert-table').addEventListener('mousedown', (e) => e.preventDefault());
$('insert-table').addEventListener('click', (e) => {
  e.stopPropagation();
  if (document.querySelector('.table-picker')) return closePopups();
  closePopups();
  const MAX_R = 8;
  const MAX_C = 8;
  const pop = document.createElement('div');
  pop.className = 'popup table-picker';
  const label = document.createElement('div');
  label.className = 'label';
  label.textContent = '表のサイズを選択';
  const grid = document.createElement('div');
  grid.className = 'grid';
  grid.style.gridTemplateColumns = `repeat(${MAX_C}, 1fr)`;
  const cells: HTMLElement[] = [];
  for (let r = 0; r < MAX_R; r++)
    for (let c = 0; c < MAX_C; c++) {
      const cell = document.createElement('div');
      cell.className = 'cell';
      cell.addEventListener('mouseenter', () => {
        cells.forEach((x, i) => x.classList.toggle('on', Math.floor(i / MAX_C) <= r && i % MAX_C <= c));
        label.textContent = `${c + 1} 列 × ${r + 1} 行（＋見出し行）`;
      });
      cell.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        closePopups();
        insertTable(view, r + 1, c + 1);
      });
      cells.push(cell);
      grid.appendChild(cell);
    }
  pop.append(label, grid);
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  pop.style.top = `${rect.bottom + 6}px`;
  pop.style.right = `${Math.max(8, window.innerWidth - rect.right)}px`;
  document.body.appendChild(pop);
});
document.addEventListener('mousedown', (e) => {
  const t = e.target as HTMLElement;
  if (!t.closest('.popup') && !t.closest('.modal') && !t.closest('#insert-table')) closePopups();
});

// ---------- モーダル（ヘルプ / ファイル切替） ----------

function modal(content: HTMLElement, cls = '') {
  closePopups();
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  const box = document.createElement('div');
  box.className = `modal ${cls}`;
  box.appendChild(content);
  backdrop.appendChild(box);
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) {
      closePopups();
      view.focus();
    }
  });
  document.body.appendChild(backdrop);
  return box;
}

function showHelp() {
  const el = document.createElement('div');
  const k = (s: string) => s.replace(/Mod\+/g, MOD).replace(/Alt\+/g, isMac ? '⌥' : 'Alt+');
  const rows = (pairs: [string, string][]) => pairs.map(([a, b]) => `<tr><td><kbd>${k(a)}</kbd></td><td>${b}</td></tr>`).join('');
  el.innerHTML = `
    <h2>ショートカット</h2>
    <table class="help-table">
      ${rows([
        ['Mod+S', '保存（入力は自動保存もされます）'],
        ['Mod+P', 'ファイルを開く / 新規作成'],
        ['Mod+Alt+N', '新しいファイル'],
        ['Mod+\\', 'サイドバーの表示切替'],
        ['Mod+Shift+\\', 'アウトラインの表示切替'],
        ['Mod+B / Mod+I', '太字 / 斜体'],
        ['Mod+E', 'インラインコード'],
        ['Mod+Shift+X', '取り消し線'],
        ['Mod+K', 'リンク'],
        ['Mod+F', '検索・置換'],
        ['Mod+Z / Mod+Shift+Z', '元に戻す / やり直し'],
        ['Tab / Shift+Tab', 'インデント（表の中ではセル移動）'],
        ['Mod+クリック', 'リンクを開く'],
      ])}
    </table>
    <h2>Vim モード</h2>
    <p>右上の <b>Vim</b> ボタンで切り替えます。基本的なモーション・オペレータ・ビジュアルモード・<code>/</code> 検索・<code>:s</code> 置換に対応しています。<code>:w</code> で保存します。</p>
    <h2>フォルダ</h2>
    <p>サイドバーの <b>新規フォルダ</b> で作成します。ファイルやフォルダはドラッグして別のフォルダに移せます。右クリック（または行の <b>…</b>）のメニューから、名前の変更・移動・削除ができます。新しいファイルは今開いているファイルと同じフォルダに作られます。</p>
    <h2>保存について</h2>
    <p>ファイルはこのブラウザの IndexedDB にだけ保存され、サーバーには送信されません。ブラウザのサイトデータを消すとファイルも消えるので、大事なものは <b>ダウンロード</b> ボタンで .md として書き出してください。</p>
  `;
  modal(el, 'help');
}

function showSwitcher() {
  const el = document.createElement('div');
  const input = document.createElement('input');
  input.className = 'switcher-input';
  input.placeholder = 'ファイル名で検索（Enter で開く / なければ新規作成）';
  const ul = document.createElement('ul');
  ul.className = 'switcher-list';
  el.append(input, ul);
  let matches: NoteFile[] = [];
  let sel = 0;
  const render = () => {
    const q = input.value.trim().toLowerCase();
    // フォルダ名でも絞り込めるように、「フォルダ / ファイル名」で検索する
    const pathOf = (f: NoteFile) => folderPath(folders, parentOf(f));
    matches = [...files]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .filter((f) => `${pathOf(f)} / ${f.name}`.toLowerCase().includes(q));
    sel = Math.min(sel, Math.max(0, matches.length - 1));
    ul.innerHTML = '';
    matches.forEach((f, i) => {
      const li = document.createElement('li');
      li.innerHTML = `${icons.file}<span class="name"></span><span class="path"></span>`;
      li.querySelector('.name')!.textContent = f.name;
      li.querySelector('.path')!.textContent = pathOf(f);
      li.className = i === sel ? 'active' : '';
      li.addEventListener('mousedown', (e) => {
        e.preventDefault();
        closePopups();
        openFile(f);
      });
      ul.appendChild(li);
    });
    if (!matches.length && q) {
      const li = document.createElement('li');
      li.className = 'active create';
      li.textContent = `「${input.value.trim()}」を新規作成`;
      ul.appendChild(li);
    }
  };
  input.addEventListener('input', () => {
    sel = 0;
    render();
  });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) {
      e.preventDefault();
      sel = Math.min(sel + 1, matches.length - 1);
      render();
    } else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) {
      e.preventDefault();
      sel = Math.max(sel - 1, 0);
      render();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      closePopups();
      if (matches[sel]) openFile(matches[sel]);
      else if (input.value.trim()) createFile(input.value.trim(), '', false);
    } else if (e.key === 'Escape') {
      closePopups();
      view.focus();
    }
  });
  render();
  modal(el, 'switcher');
  input.focus();
}

// ---------- グローバルショートカット ----------

window.addEventListener(
  'keydown',
  (e) => {
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (e.key === 'Escape' && document.querySelector('.popup, .modal-backdrop')) {
      closePopups();
      view.focus();
      return;
    }
    if (!mod) return;
    const key = e.key.toLowerCase();
    let handled = true;
    if (key === 's' && !e.shiftKey && !e.altKey) flush();
    else if (key === 'p' && !e.shiftKey && !e.altKey) showSwitcher();
    else if (e.code === 'KeyN' && e.altKey) createFile();
    else if ((key === '\\' || e.code === 'Backslash') && e.shiftKey) toggleOutline();
    else if (key === '\\' || e.code === 'Backslash') toggleSidebar();
    else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  },
  true,
);

// タブを閉じる / 隠すときに未保存分を書き込む
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && dirty.size) flush();
});
window.addEventListener('beforeunload', (e) => {
  if (dirty.size) {
    flush();
    e.preventDefault();
  }
});

// ---------- 起動 ----------

async function init() {
  applySidebar();
  applyOutline();
  applyTheme();
  applyVim();
  requestPersistence();
  try {
    [files, folders] = await Promise.all([listFiles(), listFolders()]);
    // 親が見つからないもの（途中で消えたなど）はいちばん上に出す
    const ids = new Set(folders.map((f) => f.id));
    for (const f of files) if (f.folderId && !ids.has(f.folderId)) f.folderId = null;
    for (const f of folders) if (f.parentId && !ids.has(f.parentId)) f.parentId = null;
  } catch (e) {
    console.error(e);
    alert('ブラウザのストレージ（IndexedDB）を開けませんでした。プライベートモードなどでは保存できない場合があります。');
  }
  if (!files.length) {
    await createFile(WELCOME_NAME, WELCOME, false);
  } else {
    const last = files.find((f) => f.id === settings.lastFileId) ?? [...files].sort((a, b) => b.updatedAt - a.updatedAt)[0];
    openFile(last);
  }
  setStatus('保存済み');
}

init();
