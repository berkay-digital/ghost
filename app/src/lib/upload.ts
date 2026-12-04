// Chunked demo upload: start, upload parts in order, finish.

class UploadFailed extends Error {}

async function check(res: Response): Promise<Response> {
  if (res.ok) return res
  const text = (await res.text().catch(() => "")).trim()
  throw new UploadFailed(text && text.length < 300 ? text : `Upload failed (${res.status}). Try again.`)
}

function putPart(url: string, blob: Blob, onProgress: (loaded: number) => void): Promise<void> {
  // XHR rather than fetch: it reports upload progress.
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open("PUT", url)
    xhr.setRequestHeader("content-type", "application/octet-stream")
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded)
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve()
      else {
        const text = (xhr.responseText || "").trim()
        reject(new UploadFailed(text && text.length < 300 ? text : `Upload failed (${xhr.status}). Try again.`))
      }
    }
    xhr.onerror = () => reject(new UploadFailed("Upload failed. Check your connection and try again."))
    xhr.send(blob)
  })
}

/** Upload a demo; calls onProgress with 0..1 and resolves with the analysis job id. */
export async function uploadDemo(file: File, onProgress: (p: number) => void): Promise<string> {
  try {
    const start = await check(await fetch("/api/uploads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ size: file.size }),
    }))
    const { upload, chunk } = (await start.json()) as { upload: string; chunk: number }
    for (let offset = 0; offset < file.size; offset += chunk) {
      const part = file.slice(offset, Math.min(file.size, offset + chunk))
      let attempt = 0
      for (;;) {
        try {
          await putPart(`/api/uploads/${upload}?offset=${offset}`, part, (loaded) => onProgress((offset + loaded) / file.size))
          break
        } catch (e) {
          // One retry for a dropped connection; the server rejects repeats it already has.
          if (++attempt > 1 || !(e instanceof UploadFailed) || !/connection/i.test(e.message)) throw e
        }
      }
    }
    onProgress(1)
    const done = await check(await fetch(`/api/uploads/${upload}/finish`, { method: "POST" }))
    return ((await done.json()) as { job: string }).job
  } catch (e) {
    if (e instanceof UploadFailed) throw e
    throw new UploadFailed("Upload failed. Check your connection and try again.")
  }
}
