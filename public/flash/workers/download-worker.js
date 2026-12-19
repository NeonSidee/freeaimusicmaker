// workers/download-worker.js: Resumable chunked Range downloader writing directly to OPFS via SyncAccessHandle
// Works across Chrome, Edge, Firefox, AND Safari (where main-thread createWritable isn't supported).

let aborted = false;
let currentCtrl = null;

const CHUNK_SIZE = 8 * 1024 * 1024; // 8 MiB resumable chunks (low peak RAM on mobile)
const MAX_RETRIES = 4;

async function fetchChunkWithRetry(urls, start, end) {
  let lastErr = null;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    if (aborted) throw new DOMException('Aborted', 'AbortError');
    const url = urls[attempt % urls.length];
    currentCtrl = new AbortController();
    try {
      const res = await fetch(url, {
        headers: { Range: `bytes=${start}-${end}` },
        signal: currentCtrl.signal,
      });
      if (res.status !== 206 && res.status !== 200) {
        throw new Error(`HTTP ${res.status} from ${new URL(url, self.location.origin).host}`);
      }
      const buf = new Uint8Array(await res.arrayBuffer());
      const expectedLen = end - start + 1;
      if (res.status === 200 && start === 0 && buf.byteLength >= expectedLen) {
        return buf.subarray(0, expectedLen);
      }
      if (buf.byteLength !== expectedLen) {
        throw new Error(`Short chunk: got ${buf.byteLength}, expected ${expectedLen}`);
      }
      return buf;
    } catch (err) {
      if (aborted || err.name === 'AbortError') throw new DOMException('Aborted', 'AbortError');
      lastErr = err;
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    } finally {
      currentCtrl = null;
    }
  }
  throw new Error(`Failed chunk ${start}-${end}: ${lastErr?.message || lastErr}`);
}

self.onmessage = async (ev) => {
  const msg = ev.data;
  if (msg.type === 'cancel') {
    aborted = true;
    if (currentCtrl) currentCtrl.abort();
    return;
  }
  if (msg.type !== 'download') return;

  aborted = false;
  try {
    const { files, primaryBase, fallbackBase, totalSize } = msg;
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('ace-music-v1-flash', { create: true });

    // Compute already-completed bytes (including partial .part files!)
    let priorDone = 0;
    const alreadyDone = new Set();
    for (const f of files) {
      try {
        const fh = await dir.getFileHandle(f.name);
        const file = await fh.getFile();
        if (file.size === f.size) {
          priorDone += f.size;
          alreadyDone.add(f.name);
        }
      } catch {}
    }

    for (const f of files) {
      if (aborted) throw new DOMException('Aborted', 'AbortError');
      if (alreadyDone.has(f.name)) {
        self.postMessage({
          type: 'progress',
          file: f,
          fileDone: f.size,
          fileTotal: f.size,
          totalDone: priorDone,
          totalSize,
          speedBps: 0,
          status: 'cached',
        });
        continue;
      }

      const partName = `${f.name}.part`;
      const partHandle = await dir.getFileHandle(partName, { create: true });

      // Prefer SyncAccessHandle (fast + universal in workers including Safari), fallback to createWritable
      let offset = 0;
      const urls = [
        `${primaryBase}/${f.name}`,
        ...(fallbackBase ? [`${fallbackBase}/${f.name}`] : []),
      ];

      if (typeof partHandle.createSyncAccessHandle === 'function') {
        const access = await partHandle.createSyncAccessHandle();
        try {
          offset = access.getSize();
          if (offset > f.size) {
            access.truncate(0);
            offset = 0;
          }
          const t0 = performance.now();
          let sessionBytes = 0;

          while (offset < f.size) {
            if (aborted) throw new DOMException('Aborted', 'AbortError');
            const end = Math.min(f.size - 1, offset + CHUNK_SIZE - 1);
            const chunk = await fetchChunkWithRetry(urls, offset, end);
            access.write(chunk, { at: offset });
            offset += chunk.byteLength;
            sessionBytes += chunk.byteLength;

            const elapsed = Math.max(0.05, (performance.now() - t0) / 1000);
            self.postMessage({
              type: 'progress',
              file: f,
              fileDone: offset,
              fileTotal: f.size,
              totalDone: priorDone + offset,
              totalSize,
              speedBps: sessionBytes / elapsed,
              status: 'downloading',
            });
          }
          access.flush();
        } finally {
          access.close();
        }

        // Atomically finalize: move/copy .part to final name
        if (typeof partHandle.move === 'function') {
          await partHandle.move(dir, f.name);
        } else {
          const finalHandle = await dir.getFileHandle(f.name, { create: true });
          const srcFile = await partHandle.getFile();
          const finalAccess = await finalHandle.createSyncAccessHandle();
          try {
            finalAccess.truncate(0);
            let pos = 0;
            while (pos < srcFile.size) {
              const slice = new Uint8Array(await srcFile.slice(pos, pos + CHUNK_SIZE).arrayBuffer());
              finalAccess.write(slice, { at: pos });
              pos += slice.byteLength;
            }
            finalAccess.flush();
          } finally {
            finalAccess.close();
          }
          await dir.removeEntry(partName);
        }
      } else {
        // Fallback: createWritable streaming
        const finalHandle = await dir.getFileHandle(f.name, { create: true });
        const writable = await finalHandle.createWritable();
        const t0 = performance.now();
        try {
          while (offset < f.size) {
            if (aborted) throw new DOMException('Aborted', 'AbortError');
            const end = Math.min(f.size - 1, offset + CHUNK_SIZE - 1);
            const chunk = await fetchChunkWithRetry(urls, offset, end);
            await writable.write(chunk);
            offset += chunk.byteLength;
            const elapsed = Math.max(0.05, (performance.now() - t0) / 1000);
            self.postMessage({
              type: 'progress',
              file: f,
              fileDone: offset,
              fileTotal: f.size,
              totalDone: priorDone + offset,
              totalSize,
              speedBps: offset / elapsed,
              status: 'downloading',
            });
          }
          await writable.close();
        } catch (err) {
          try { await writable.abort(); } catch {}
          throw err;
        }
      }

      priorDone += f.size;
    }

    self.postMessage({ type: 'done' });
  } catch (err) {
    self.postMessage({
      type: 'error',
      aborted: aborted || err.name === 'AbortError',
      error: String(err?.message || err),
    });
  }
};
