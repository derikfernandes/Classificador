import { useState, useCallback } from 'react';
import { GoogleGenAI } from "@google/genai";

const getGeminiApiKey = () => {
  return import.meta.env.VITE_GEMINI_API_KEY ?? process.env.GEMINI_API_KEY;
};

export interface Message {
  role: 'user' | 'model';
  content: string;
}

export function useGemini() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sendMessage = useCallback(async (content: string) => {
    setIsLoading(true);
    setError(null);
    
    const newUserMessage: Message = { role: 'user', content };
    setMessages(prev => [...prev, newUserMessage]);

    try {
      const apiKey = getGeminiApiKey();
      if (!apiKey) {
        throw new Error('GEMINI_API_KEY ausente');
      }

      const ai = new GoogleGenAI({ apiKey });
      const response = await ai.models.generateContent({
        model: "gemini-3-flash-preview",
        contents: [
          ...messages.map(m => ({
            role: m.role,
            parts: [{ text: m.content }]
          })),
          { role: 'user', parts: [{ text: content }] }
        ],
        config: {
          systemInstruction: "Você é o arquiteto sênior da Crias.ai. Sua missão atual é ajudar a transformar protótipos de Python (especialmente do Google Colab) em interfaces web React elegantes e funcionais. Se o usuário colar código, analise-o e explique como ele será integrado ao frontend. Se for uma conversa geral, aja como um assistente educacional de elite. Sempre use Português do Brasil.",
        }
      });

      const modelResponse = response.text || "Desculpe, não consegui processar sua resposta.";
      setMessages(prev => [...prev, { role: 'model', content: modelResponse }]);
    } catch (err) {
      console.error("Gemini Error:", err);
      setError("Ocorreu um erro ao falar com a IA. Verifique sua conexão.");
    } finally {
      setIsLoading(false);
    }
  }, [messages]);

  return {
    messages,
    sendMessage,
    isLoading,
    error,
    setMessages
  };
}
