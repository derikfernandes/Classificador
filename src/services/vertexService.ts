let cachedAccessToken: string | null = null;
let cachedAccessTokenExpiresAt = 0;
let tokenRequestInFlight: Promise<string> | null = null;

export async function getVertexAccessToken() {
  const now = Date.now();
  if (cachedAccessToken && now < cachedAccessTokenExpiresAt) {
    return cachedAccessToken;
  }

  if (tokenRequestInFlight) {
    return tokenRequestInFlight;
  }

  const clientId = import.meta.env.VITE_VERTEX_CLIENT_ID;
  const clientSecret = import.meta.env.VITE_VERTEX_CLIENT_SECRET;
  const refreshToken = import.meta.env.VITE_VERTEX_REFRESH_TOKEN;

  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error("Credenciais do Vertex AI não configuradas no .env");
  }

  tokenRequestInFlight = (async () => {
    const response = await fetch("https://accounts.google.com/o/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }),
    });

    if (!response.ok) {
      const err = await response.text();
      throw new Error(`Erro ao gerar token: ${err}`);
    }

    const data = await response.json();
    const accessToken = data.access_token as string;
    const expiresInSec = Number(data.expires_in ?? 3600);
    // Renova 60s antes do vencimento para evitar expiração em requisição ativa.
    cachedAccessToken = accessToken;
    cachedAccessTokenExpiresAt = Date.now() + Math.max(60, expiresInSec - 60) * 1000;
    return accessToken;
  })();

  try {
    return await tokenRequestInFlight;
  } finally {
    tokenRequestInFlight = null;
  }
}

export async function callVertexGemini(
  systemInstruction: string,
  userText: string,
  accessToken: string
) {
  const projectId = import.meta.env.VITE_VERTEX_PROJECT_ID;
  const location = import.meta.env.VITE_VERTEX_LOCATION || "us-central1";
  const modelId = import.meta.env.VITE_VERTEX_MODEL_ID || "gemini-2.5-flash";

  if (!projectId) {
    throw new Error("VITE_VERTEX_PROJECT_ID não configurado no .env.local");
  }

  const url = `https://${location}-aiplatform.googleapis.com/v1/projects/${projectId}/locations/${location}/publishers/google/models/${modelId}:generateContent`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemInstruction }]
      },
      contents: [
        {
          role: "user",
          parts: [{ text: userText }]
        }
      ],
      generationConfig: {
        responseModalities: ["TEXT"],
        temperature: 0.13,
        topK: 8,
        topP: 0.55,
        maxOutputTokens: 50000,
        stopSequences: [],
      },
      safetySettings: [
        { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_ONLY_HIGH" },
        { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_ONLY_HIGH" },
        { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_ONLY_HIGH" },
        { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_ONLY_HIGH" },
      ],
    }),
  });

  if (!response.ok) {
    const err = await response.text();
    throw new Error(`Erro na Vertex API: ${err}`);
  }

  const data = await response.json();
  return data.candidates?.[0]?.content?.parts?.[0]?.text || "Sem resposta";
}
