import { coerceJson } from './utils';

/** Provider-agnostic AI interface */
export interface AIResult {
    content: string;
    metadata?: {
        tags?: string[];
        links?: string[];
        [k: string]: any;
    };
}

export interface GenerateOptions {
    model: string;
    systemPrompt?: string;
    customPrompt: string; // already templated with {{content}} replaced
    content: string;      // selection or whole note body
}

export interface AIProvider {
    id: string;
    name: string;
    /** Optional: live model listing */
    getModels?(apiKey: string, baseUrl?: string): Promise<string[]>;
    /** Generate: must return JSON per contract */
    generate(apiKey: string, opts: GenerateOptions, baseUrl?: string): Promise<AIResult>;
}

/**
 * Gemini provider (Google Generative Language API v1beta)
 * Base URL default: https://generativelanguage.googleapis.com
 */
export class GeminiProvider implements AIProvider {
    id = 'gemini';
    name = 'Google Gemini';

    async getModels(_apiKey: string, baseUrl?: string): Promise<string[]> {
        // Keep static list for now; you can implement the listing endpoint if needed.
        return [
            'gemini-2.5-pro',
            'gemini-2.5-flash'
        ];
    }

    async generate(apiKey: string, opts: GenerateOptions, baseUrl?: string): Promise<AIResult> {
        if (!apiKey) throw new Error('Gemini API key missing');
        const root = baseUrl?.replace(/\/$/, '') || 'https://generativelanguage.googleapis.com';
        const url = `${root}/v1beta/models/${encodeURIComponent(opts.model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

        const system = (opts.systemPrompt || '').trim();

        const instruction = [
            system ? `SYSTEM:\n${system}` : '',
            `TASK: Apply the following Custom Prompt to the provided note content.`,
            `Return STRICT JSON ONLY with keys: content (markdown string) and metadata (object with optional tags: string[], links: string[]).`,
            `Do not include backticks or any prose outside JSON.`,
            `Custom Prompt:\n${opts.customPrompt}`,
            `NOTE CONTENT START\n${opts.content}\nNOTE CONTENT END`
        ].filter(Boolean).join('\n\n');

        const payload = {
            contents: [
                {
                    role: 'user',
                    parts: [{ text: instruction }]
                }
            ],
            generationConfig: {
                temperature: 0,                   // make output deterministic
                response_mime_type: "application/json" // force JSON body
            }
        } as any;

        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        if (!res.ok) throw new Error(`Gemini error: ${res.status} ${res.statusText}`);
        const json = await res.json();

        // Extract text from parts (Gemini returns an array of parts)
        const parts = json?.candidates?.[0]?.content?.parts ?? [];
        const text = parts.map((p: any) => p?.text ?? '').filter(Boolean).join('\n');

        // Tolerant parse (handles fences, smart quotes, trailing commas, extra prose)
        const parsed = coerceJson<AIResult>(text);

        if (!parsed || typeof parsed.content !== 'string') {
            throw new Error('Model did not return the required JSON with a string `content`.');
        }

        return parsed;
    }
}

/**
 * OpenAI provider (ready for later) – Chat Completions style
 * Base URL default: https://api.openai.com
 */
export class OpenAIProvider implements AIProvider {
    id = 'openai';
    name = 'OpenAI';

    async getModels(_apiKey: string, _baseUrl?: string): Promise<string[]> {
        // Static defaults; you can implement the /models call if desired.
        return [
            'gpt-4o-mini',
            'gpt-4o',
            'gpt-4.1-mini',
            'gpt-4.1'
        ];
    }

    async generate(apiKey: string, opts: GenerateOptions, baseUrl?: string): Promise<AIResult> {
        if (!apiKey) throw new Error('OpenAI API key missing');
        const root = baseUrl?.replace(/\/$/, '') || 'https://api.openai.com';
        const url = `${root}/v1/chat/completions`;

        const system = (opts.systemPrompt || '').trim();

        const messages = [
            system ? { role: 'system', content: system } : undefined,
            {
                role: 'user',
                content: [
                    {
                        type: 'text',
                        text: [
                            `TASK: Apply the following Custom Prompt to the provided note content.`,
                            `Return STRICT JSON ONLY with keys: content (markdown string) and metadata (object with optional tags: string[], links: string[]).`,
                            `Do not include backticks or any prose outside JSON.`,
                            `Custom Prompt:\n${opts.customPrompt}`,
                            `NOTE CONTENT START\n${opts.content}\nNOTE CONTENT END`
                        ].join('\n\n')
                    }
                ] as any
            }
        ].filter(Boolean);

        const res = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`
            },
            body: JSON.stringify({
                model: opts.model,
                messages,
                temperature: 0.2
            })
        });

        if (!res.ok) throw new Error(`OpenAI error: ${res.status} ${res.statusText}`);
        const json = await res.json();

        const text = json?.choices?.[0]?.message?.content || '';
        if (!text) throw new Error('OpenAI returned empty response');

        const parsed = coerceJson<AIResult>(text);


        if (!parsed || typeof parsed.content !== 'string') {
            throw new Error('Model did not return the required JSON with a string `content`.');
        }
        return parsed;
    }
}

export const PROVIDERS: Record<string, AIProvider> = {
    gemini: new GeminiProvider(),
    openai: new OpenAIProvider()
};