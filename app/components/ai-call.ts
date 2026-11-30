/** Kirim satu permintaan AI ke server lokal dan kembalikan JSON-nya, atau lempar galat berpesan jelas. */
export async function postAi<T = unknown>(url: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error ?? `Server membalas ${response.status}.`);
  return data as T;
}
