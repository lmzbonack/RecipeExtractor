import { extractDomain, getRenderMethod, setRenderMethod, RenderMethod } from "./kv";
import { unauthorizedResponse, badRequestResponse, errorResponse } from "./errors";
import { extractTextFromHtml, fetchHtmlSimple } from "./util";

interface Env {
  AI: Ai;
  API_KEY: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  CLOUDFLARE_API_TOKEN: string;
  DOMAIN_RENDER_KV: KVNamespace;
}

const RECIPE_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string" },
    author: { type: "string" },
    prep_time_in_minutes: { type: "number" },
    cook_time_in_minutes: { type: "number" },
    ingredients: {
      type: "array",
      items: { type: "string" }
    },
    instructions: {
      type: "array",
      items: { type: "string" }
    }
  },
  required: ["name", "ingredients", "instructions"]
};

async function fetchHtmlBrowser(url: string, accountId: string, apiToken: string, waitForNetworkIdle: boolean): Promise<string> {
  console.log(`Fetching HTML with browser rendering (networkIdle=${waitForNetworkIdle}) from:`, url);

  const requestBody: Record<string, unknown> = {
    url,
    viewport: { width: 1280, height: 720 }
  };
  
  if (waitForNetworkIdle) {
    requestBody.gotoOptions = { waitUntil: "networkidle2" };
  }

  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/browser-rendering/content`,
    {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(requestBody)
    }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Browser render failed: ${response.status} - ${errorText}`);
  }

  const text = await response.text();
  const data = JSON.parse(text);
  
  if (!data.success) {
    throw new Error(`Browser rendering failed: ${JSON.stringify(data)}`);
  }
  
  const html = data.result;

  const cleanedHtml = extractTextFromHtml(html);
  const truncated = cleanedHtml.slice(0, 12000);

  if (!truncated || typeof truncated !== "string") {
    throw new Error("No HTML content returned from browser rendering");
  }
  
  console.log("Browser render HTML length:", truncated.length);
  return cleanedHtml;
}

async function tryRenderMethod(method: RenderMethod, recipeUrl: string, env: Env): Promise<string> {
  switch (method) {
    case "simple":
      return await fetchHtmlSimple(recipeUrl);
    case "browser":
      return await fetchHtmlBrowser(recipeUrl, env.CLOUDFLARE_ACCOUNT_ID, env.CLOUDFLARE_API_TOKEN, false);
    case "browser-idle":
      return await fetchHtmlBrowser(recipeUrl, env.CLOUDFLARE_ACCOUNT_ID, env.CLOUDFLARE_API_TOKEN, true);
  }
}

async function extractRecipe(html: string, env: Env): Promise<Record<string, unknown>> {
  const systemPrompt = `You are a precise recipe extraction assistant. 
  Extract ONLY information explicitly present in the provided text.
  If a field is not found in the text, use null - do NOT invent or infer values.
  Return valid JSON matching the schema exactly.`;
  
  const userPrompt = `Extract the recipe from this webpage text. 
  Only use information directly stated in the text below.
  
  TEXT:
  ${html}`;
  console.log("Calling AI model with JSON schema...");

  const response = await env.AI.run(
    "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    {
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt }
      ],
      response_format: {
        type: "json_schema",
        json_schema: RECIPE_SCHEMA
      }
    }
  );

  console.log("AI response type:", typeof response);
  console.log("AI response:", JSON.stringify(response).slice(0, 500));

  if (typeof response === "string") {
    return JSON.parse(response);
  }

  const responseObj = response as Record<string, unknown>;
  if (responseObj.response) {
    if (typeof responseObj.response === "string") {
      return JSON.parse(responseObj.response);
    }
    if (typeof responseObj.response === "object") {
      return responseObj.response as Record<string, unknown>;
    }
  }

  return responseObj;
}

function isValidRecipeResponse(recipe: unknown): boolean {
  if (!recipe || typeof recipe !== "object") return false;
  const r = recipe as Record<string, unknown>;
  const name = r.name;
  const ingredients = r.ingredients;
  const instructions = r.instructions;
  
  return (
    typeof name === "string" && name.length > 0 &&
    Array.isArray(ingredients) && ingredients.length > 0 &&
    Array.isArray(instructions) && instructions.length > 0
  );
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname !== "/" && !url.pathname.startsWith("/extract")) {
      return new Response("Not Found", { status: 404 });
    }

    const providedKey = url.searchParams.get("key");
    if (!providedKey || providedKey !== env.API_KEY) {
      return unauthorizedResponse();
    }

    const recipeUrl = url.searchParams.get("url");
    if (!recipeUrl) {
      return badRequestResponse("Missing 'url' parameter");
    }

    const domain = extractDomain(recipeUrl);
    if (!domain) {
      return badRequestResponse("Invalid URL");
    }

    const methods: RenderMethod[] = ["simple", "browser", "browser-idle"];
    const storedMethod = await getRenderMethod(domain, env.DOMAIN_RENDER_KV);
    const methodsToTry = storedMethod ? [storedMethod, ...methods.filter(m => m !== storedMethod)] : methods;

    let html: string;
    let foundMethod: RenderMethod | null = null;
    let recipe: Record<string, unknown> | null = null;

    for (const method of methodsToTry) {
      try {
        html = await tryRenderMethod(method, recipeUrl, env);
        recipe = await extractRecipe(html, env) as Record<string, unknown>;
        
        if (!isValidRecipeResponse(recipe)) {
          console.log(`Method "${method}" returned invalid/empty response, trying next...`);
          continue;
        }
        
        foundMethod = method;
        break;
      } catch (error) {
        console.log(`Method "${method}" failed:`, error instanceof Error ? error.message : String(error));
        continue;
      }
    }

    if (!foundMethod || !recipe) {
      return errorResponse("Failed to extract recipe: all methods failed or returned invalid data");
    }

    if (!storedMethod && foundMethod) {
      await setRenderMethod(domain, foundMethod, env.DOMAIN_RENDER_KV);
      console.log(`Learned method "${foundMethod}" for domain: ${domain}`);
    }

    return new Response(JSON.stringify(recipe), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  }
};
