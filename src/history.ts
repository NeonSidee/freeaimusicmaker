// Songs are kept in this browser (IndexedDB) so a refresh doesn't lose them.
import type { HeardWord, Voiced } from "./lyrics";
import type { SongSettings } from "./protocol";

export interface SavedSong {
  readonly id: string;
  readonly createdAt: number;
  readonly title: string;
  readonly settings: SongSettings;
  readonly seed: number;
  readonly durationSeconds: number;
  readonly wav: Blob;
  /** Made in the background after the song; absent until then. */
  readonly mp3?: Blob | undefined;
  /** When each word was heard in the song; absent until it has been listened to. */
  readonly heard?: readonly HeardWord[] | undefined;
  /** When someone is singing, from the voice on its own; absent on songs followed the old way. */
  readonly voiced?: Voiced | undefined;
  /** How long this device took to make it, in ms; absent on older songs. */
  readonly makeMs?: number | undefined;
  /** The first song also downloaded the music AI, which is in makeMs. */
  readonly withDownload?: boolean | undefined;
  /** Which way of following the words made `heard`; older ways get redone. */
  readonly wordsVersion?: number | undefined;
}

const DB_NAME = "songgen";
const STORE = "songs";
const MAX_SONGS = 30;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: "id" }).createIndex("createdAt", "createdAt");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function run<T>(mode: IDBTransactionMode, body: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const request = body(tx.objectStore(STORE));
        tx.oncomplete = () => {
          db.close();
          resolve(request.result);
        };
        tx.onerror = () => reject(tx.error);
      }),
  );
}

export async function listSongs(): Promise<SavedSong[]> {
  try {
    const songs = await run<SavedSong[]>("readonly", (s) => s.getAll() as IDBRequest<SavedSong[]>);
    return songs.sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

/** Add the finished MP3 to a saved song. */
export async function attachMp3(id: string, mp3: Blob): Promise<void> {
  try {
    const song = await run<SavedSong | undefined>("readonly", (s) => s.get(id) as IDBRequest<SavedSong | undefined>);
    if (song) await run("readwrite", (s) => s.put({ ...song, mp3 }));
  } catch (error) {
    console.warn("Could not save the MP3 to history", error);
  }
}

/** Give a saved song a new name. */
export async function renameSong(id: string, title: string): Promise<void> {
  const song = await run<SavedSong | undefined>("readonly", (s) => s.get(id) as IDBRequest<SavedSong | undefined>);
  if (song) await run("readwrite", (s) => s.put({ ...song, title }));
}

/** Add the heard words to a saved song. */
export async function attachHeard(id: string, heard: readonly HeardWord[], voiced?: Voiced, wordsVersion?: number): Promise<void> {
  try {
    const song = await run<SavedSong | undefined>("readonly", (s) => s.get(id) as IDBRequest<SavedSong | undefined>);
    if (song) await run("readwrite", (s) => s.put({ ...song, heard, voiced, wordsVersion }));
  } catch (error) {
    console.warn("Could not save the word timing", error);
  }
}

export async function saveSong(song: SavedSong): Promise<void> {
  try {
    await run("readwrite", (s) => s.put(song));
    const all = await listSongs();
    for (const old of all.slice(MAX_SONGS)) await deleteSong(old.id);
  } catch (error) {
    console.warn("Could not save song to history", error);
  }
}

export async function deleteSong(id: string): Promise<void> {
  await run("readwrite", (s) => s.delete(id));
}

export function titleFor(settings: SongSettings): string {
  const firstLine = settings.instrumental
    ? ""
    : settings.lyrics
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l && !/^\[.*\]$/.test(l));
  const base = firstLine || settings.style.trim() || "Untitled song";
  return base.length > 48 ? `${base.slice(0, 47).trimEnd()}…` : base;
}
