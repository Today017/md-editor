// フォルダ階層をたどるための小さな関数群（画面には触れない）
import type { Folder, NoteFile } from './storage';

export type FolderId = string | null;

export const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name, 'ja', { numeric: true });

export const parentOf = (f: NoteFile): FolderId => f.folderId ?? null;

export function childFolders(folders: Folder[], parentId: FolderId): Folder[] {
  return folders.filter((f) => f.parentId === parentId).sort(byName);
}

export function childFiles(files: NoteFile[], folderId: FolderId): NoteFile[] {
  return files.filter((f) => parentOf(f) === folderId).sort(byName);
}

/** いちばん上から順に並べた祖先フォルダ（自分を含む） */
export function ancestry(folders: Folder[], id: FolderId): Folder[] {
  const out: Folder[] = [];
  const seen = new Set<string>();
  while (id && !seen.has(id)) {
    seen.add(id);
    const f = folders.find((x) => x.id === id);
    if (!f) break;
    out.unshift(f);
    id = f.parentId;
  }
  return out;
}

export function folderPath(folders: Folder[], id: FolderId): string {
  return ancestry(folders, id)
    .map((f) => f.name)
    .join(' / ');
}

/** 指定フォルダとその中にあるすべてのフォルダの id */
export function subtree(folders: Folder[], id: string): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of folders)
      if (f.parentId && out.has(f.parentId) && !out.has(f.id)) {
        out.add(f.id);
        grew = true;
      }
  }
  return out;
}

export function uniqueName(taken: Iterable<string>, base: string): string {
  const names = new Set(taken);
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}
