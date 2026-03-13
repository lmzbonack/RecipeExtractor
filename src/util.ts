export async function fetchHtmlSimple(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Simple fetch failed: ${response.status}`);
  }
  return await response.text();
}
