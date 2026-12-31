// Pages already read, images taken from websites, and the document being printed.
let opening;
const open = () => (opening ??= new Promise((resolve, reject) => {
  const r = indexedDB.open("image-to-text", 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore("pages");
    r.result.createObjectStore("web", { keyPath: "id", autoIncrement: true });
    r.result.createObjectStore("misc");
  };
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
}));

async function run(store, mode, action) {
  const tx = (await open()).transaction(store, mode);
  const request = action(tx.objectStore(store));
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

export const get = (store, key) => run(store, "readonly", (s) => s.get(key));
export const all = (store) => run(store, "readonly", (s) => s.getAll());
export const put = (store, value, key) => run(store, "readwrite", (s) => s.put(value, key));
export const remove = (store, key) => run(store, "readwrite", (s) => s.delete(key));
export const clear = (store) => run(store, "readwrite", (s) => s.clear());
