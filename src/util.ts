export async function fetchHtmlSimple(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Simple fetch failed: ${response.status}`);
  }
  return await response.text();
}


export function extractTextFromHtml(html) {
  // Remove script, style, nav, footer, ads - they're noise
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<nav[\s\S]*?<\/nav>/gi, '')
    .replace(/<footer[\s\S]*?<\/footer>/gi, '')
    .replace(/<header[\s\S]*?<\/header>/gi, '')
    .replace(/<aside[\s\S]*?<\/aside>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]+>/g, ' ')      // strip remaining tags
    .replace(/\s+/g, ' ')          // collapse whitespace
    .trim();
  return cleaned;
}
