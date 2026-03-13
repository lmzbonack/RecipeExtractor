export type RenderMethod = "simple" | "browser" | "browser-idle";

export async function getRenderMethod(domain: string, kv: KVNamespace): Promise<RenderMethod | null> {
  const result = await kv.get(domain);
  if (result === "simple" || result === "browser" || result === "browser-idle") {
    return result;
  }
  return null;
}

export async function setRenderMethod(domain: string, method: RenderMethod, kv: KVNamespace): Promise<void> {
  await kv.put(domain, method);
}

export function extractDomain(urlString: string): string {
  try {
    const url = new URL(urlString);
    return url.hostname;
  } catch {
    return "";
  }
}
