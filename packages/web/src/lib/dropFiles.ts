/** Folder files arrive as bare basenames; carry the relative path in the name so same-named files stay distinct. */
function withRelativeName(file: File, relativePath: string): File {
  if (relativePath === file.name) return file;
  return new File([file], relativePath, { type: file.type, lastModified: file.lastModified });
}

/** Walks a dropped entry depth-first; `readEntries` returns at most ~100 per call, so it loops until empty. */
function collectEntryFiles(entry: FileSystemEntry, prefix: string): Promise<File[]> {
  if (entry.isFile) {
    return new Promise((resolve, reject) => {
      (entry as FileSystemFileEntry).file(
        (file) => resolve([withRelativeName(file, `${prefix}${file.name}`)]),
        reject,
      );
    });
  }
  if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    const readAll = (): Promise<FileSystemEntry[]> =>
      new Promise((resolve, reject) => {
        const acc: FileSystemEntry[] = [];
        const readBatch = () => {
          reader.readEntries((batch) => {
            if (batch.length === 0) {
              resolve(acc);
              return;
            }
            acc.push(...batch);
            readBatch();
          }, reject);
        };
        readBatch();
      });
    return readAll().then((entries) =>
      Promise.all(entries.map((e) => collectEntryFiles(e, `${prefix}${entry.name}/`))).then(
        (nested) => nested.flat(),
      ),
    );
  }
  return Promise.resolve([]);
}

/** Every file a drop carries, folders walked recursively; falls back to the flat file list where entries are unavailable. */
export async function filesFromDataTransfer(dt: DataTransfer): Promise<File[]> {
  const items = dt.items ? Array.from(dt.items) : [];
  const entries = items
    .map((item) => (typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null))
    .filter((e): e is FileSystemEntry => e !== null);
  if (entries.length > 0) {
    const nested = await Promise.all(entries.map((e) => collectEntryFiles(e, '')));
    return nested.flat();
  }
  return Array.from(dt.files ?? []);
}

/** `types` is populated during dragenter/dragover; `files` is empty until drop. */
export function dragHasFiles(e: React.DragEvent): boolean {
  return Array.from(e.dataTransfer.types).includes('Files');
}
