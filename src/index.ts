interface Env {
  AI: Ai;
  API_KEY: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  CLOUDFLARE_API_TOKEN: string;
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

async function fetchHtmlWithBrowser(url: string, accountId: string, apiToken: string): Promise<string> {
  console.log("Fetching HTML with browser rendering from:", url);

  try {
    return await doBrowserFetch(url, accountId, apiToken, "networkidle2");
  } catch (error) {
    console.log("networkidle2 failed, trying without gotoOptions...", error instanceof Error ? error.message : String(error));
    return await doBrowserFetch(url, accountId, apiToken, null);
  }
}

async function doBrowserFetch(url: string, accountId: string, apiToken: string, waitUntil: string | null): Promise<string> {
  const requestBody: Record<string, unknown> = {
    url,
    viewport: { width: 1280, height: 720 }
  };
  
  if (waitUntil) {
    requestBody.gotoOptions = { waitUntil };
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
  if (!html || typeof html !== "string") {
    throw new Error("No HTML content returned from browser rendering");
  }
  
  console.log("Browser render HTML length:", html.length);
  return html;
}

async function extractRecipe(html: string, env: Env): Promise<{ name: string; author?: string; prep_time_in_minutes?: number; cook_time_in_minutes?: number; ingredients: string[]; instructions: string[] }> {
  const systemPrompt = `You are a recipe extraction assistant. Extract the recipe name, ingredients, and cooking instructions from the following HTML content of a recipe webpage. Return only valid JSON matching the schema provided.`;

  const userPrompt = `Extract the recipe from this HTML:\n\n${html.slice(0, 50000)}`;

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
  if (responseObj.response && typeof responseObj.response === "string") {
    return JSON.parse(responseObj.response);
  }

  return responseObj as { name: string; ingredients: string[]; instructions: string[] };
}

function unauthorizedResponse(): Response {
  return new Response(JSON.stringify({ error: "Unauthorized" }), {
    status: 401,
    headers: { "Content-Type": "application/json" }
  });
}

function badRequestResponse(message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status: 400,
    headers: { "Content-Type": "application/json" }
  });
}

function errorResponse(message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status: 500,
    headers: { "Content-Type": "application/json" }
  });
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

    let html: string;

    try {
      html = await fetchHtmlWithBrowser(recipeUrl, env.CLOUDFLARE_ACCOUNT_ID, env.CLOUDFLARE_API_TOKEN);
    } catch (fetchError) {
      console.error("Browser rendering failed:", fetchError);
      return errorResponse(`Failed to fetch recipe: ${fetchError instanceof Error ? fetchError.message : "Unknown error"}`);
    }

    try {
      const recipe = await extractRecipe(html, env);
      return new Response(JSON.stringify(recipe), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    } catch (aiError) {
      console.error("AI extraction error:", aiError);
      const errorMessage = aiError instanceof Error ? aiError.message : String(aiError);
      return errorResponse(`Failed to extract recipe: ${errorMessage}`);
    }
  }
};
