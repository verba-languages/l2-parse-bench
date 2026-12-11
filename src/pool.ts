export async function pool<T, R>(
  items: T[],
  size: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return []
  const out: R[] = new Array(items.length)
  let next = 0
  const safeSize = Number.isFinite(size) && size >= 1 ? Math.floor(size) : 1
  const workers = Math.min(safeSize, items.length)
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await worker(items[i]!, i)
      }
    })
  )
  return out
}
