export class ApiError extends Error { status: number; constructor(s: number, m: string) { super(m); this.status = s; } }
export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const raw = body instanceof Blob;
  let r: Response;
  try {
    r = await fetch(path, { method, body: body === undefined ? undefined : raw ? body : JSON.stringify(body), headers: body === undefined || raw ? {} : { "Content-Type": "application/json" } });
  } catch { throw new ApiError(0, "Can't reach Together. Check your connection and try again."); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(r.status, d.error || "Something broke on our side. Try again.");
  return d;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Sends a video in 8 MB pieces. If the connection drops, it carries on from the last piece received. */
export async function uploadVideo(file: File, details: object, onProgress: (f: number) => void, signal: AbortSignal): Promise<string> {
  const { id, chunk } = await api("POST", "/api/uploads", { ...details, filename: file.name, size: file.size });
  let at = 0, fails = 0;
  while (at < file.size) {
    try {
      at = await put(`/api/uploads/${id}?offset=${at}`, file.slice(at, at + chunk), (n) => onProgress((at + n) / file.size), signal);
      fails = 0;
    } catch (e) {
      if (signal.aborted) { api("DELETE", `/api/media/${id}`).catch(() => {}); throw e; }
      if (e instanceof ApiError && [400, 401, 404, 413].includes(e.status)) throw e;
      if (++fails > 30) throw new ApiError(0, "The upload kept losing its connection. Try again on a steadier network.");
      await sleep(Math.min(15_000, 500 * 2 ** fails));
      at = (await api("GET", `/api/uploads/${id}`).catch(() => ({ received: at }))).received;
    }
    onProgress(at / file.size);
  }
  return id;
}
function put(url: string, blob: Blob, onProgress: (n: number) => void, signal: AbortSignal) {
  return new Promise<number>((ok, fail) => {
    const x = new XMLHttpRequest(); // fetch can't report upload progress
    x.open("PUT", url);
    x.upload.onprogress = (e) => onProgress(e.loaded);
    x.onload = () => { let d: any = {}; try { d = JSON.parse(x.responseText); } catch {} x.status === 200 || x.status === 409 ? ok(d.received) : fail(new ApiError(x.status, d.error || "Upload failed.")); };
    x.onerror = () => fail(new ApiError(0, "Upload interrupted."));
    x.onabort = () => fail(new ApiError(0, "Upload cancelled."));
    signal.addEventListener("abort", () => x.abort(), { once: true });
    x.send(blob);
  });
}
export async function uploadImage(file: Blob, maxSide = 1600): Promise<string> {
  let b = file;
  // Shrink big photos before sending. GIFs are left alone so they keep moving.
  if (file.type !== "image/gif") {
    const img = await createImageBitmap(file).catch(() => null);
    if (img && (Math.max(img.width, img.height) > maxSide || file.size > 1.5e6)) {
      const k = Math.min(1, maxSide / Math.max(img.width, img.height)), c = document.createElement("canvas");
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
      b = await new Promise((r) => c.toBlob((x) => r(x || file), "image/jpeg", 0.85));
    }
  }
  return (await api("POST", "/api/images", new Blob([b]))).url;
}
