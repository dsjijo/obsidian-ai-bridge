'use strict';

var obsidian = require('obsidian');

const DEFAULT_SETTINGS = {
    providerId: 'gemini',
    geminiApiKey: '',
    geminiBaseUrl: '',
    openaiApiKey: '',
    openaiBaseUrl: '',
    model: 'gemini-2.5-pro', // modern default
    systemPrompt: `You are an Obsidian note formatter.

Return STRICT JSON ONLY (no prose, no code fences).
Schema:
{
  "content": "<markdown body>",
  "metadata": {
    "title": "<string or empty>",
    "project": "<Project Name or empty>",
    "tags": ["tag-1", "tag-2"],
    "links": ["[[WikiLink]]", "https://url"]
  }
}

Rules:
- Do not invent facts. If unsure, leave the field empty.
- If the project is clear, set metadata.project to that exact name; otherwise set it to "" (empty). Never use a person’s name as the project.
- Prefer the project/entity over people in metadata.links; include the project once.
- "content" must be clean Markdown (no YAML frontmatter, no JSON, no fences).
- Preserve meaning, entities, dates, and action items.
- If the input is a selection, treat it as a standalone note fragment.
- Never wrap anything in backticks or code fences.
`,
    customPromptTemplate: `Rewrite and structure the note as concise, readable meeting notes. Keep all facts. Use clear Markdown sections:

- Summary
- Key Discussion Points & Decisions
- Attendees (as [[Wiki Links]] if names are present)
- Action Items (bulleted, with owners if mentioned)
- (Optional) Technical Details

Include a single [[Project Name]] link in the body only if the project is known (do not spam it).
Do NOT output YAML frontmatter or code fences. The Markdown body goes to "content" and metadata goes to "metadata" per the System Prompt.

CONTENT:
{{content}}
`,
    requiredMetadataKeys: ['title', 'project', 'tags', 'links'],
    projectsRoot: 'projects',
    embeddingsModel: 'text-embedding-004',
    ragIndexPath: '.obsidian/plugins/obsidian-ai-bridge/index.json',
    ragChunkSize: 1000,
    ragChunkOverlap: 150,
    ragInclude: ['**/*.md'],
    ragExclude: ['.obsidian/**', '**/.trash/**'],
    ragTopK: 8,
    ragMaxContextChars: 12000,
    ragHistoryLimit: 25,
    ragIncludeRoots: ['projects'], // set [] if you want whole vault
    ragMinChars: 200,
    ragMaxChars: 1200,
    ragTargetChars: 800,
};
class BridgeSettingTab extends obsidian.PluginSettingTab {
    constructor(app, plugin) {
        super(app, plugin);
        this.plugin = plugin;
    }
    display() {
        const { containerEl } = this;
        containerEl.empty();
        containerEl.createEl('h2', { text: 'AI Bridge Settings' });
        new obsidian.Setting(containerEl)
            .setName('Projects root')
            .setDesc('Top-level folder for projects')
            .addText(t => t.setPlaceholder('projects')
            .setValue(this.plugin.settings.projectsRoot || 'projects')
            .onChange(async (v) => { this.plugin.settings.projectsRoot = v || 'projects'; await this.plugin.saveSettings(); }));
        new obsidian.Setting(containerEl)
            .setName('Provider')
            .setDesc('Choose the AI provider to use')
            .addDropdown(d => d
            .addOption('gemini', 'Google Gemini')
            .addOption('openai', 'OpenAI')
            .setValue(this.plugin.settings.providerId)
            .onChange(async (v) => {
            this.plugin.settings.providerId = v;
            await this.plugin.saveSettings();
            this.display();
        }));
        if (this.plugin.settings.providerId === 'gemini') {
            new obsidian.Setting(containerEl)
                .setName('Gemini API Key')
                .addText(t => t.setPlaceholder('AIza...')
                .setValue(this.plugin.settings.geminiApiKey || '')
                .onChange(async (v) => { this.plugin.settings.geminiApiKey = v; await this.plugin.saveSettings(); }));
            new obsidian.Setting(containerEl)
                .setName('Gemini Base URL (optional)')
                .setDesc('Default: https://generativelanguage.googleapis.com')
                .addText(t => t.setPlaceholder('https://...')
                .setValue(this.plugin.settings.geminiBaseUrl || '')
                .onChange(async (v) => { this.plugin.settings.geminiBaseUrl = v; await this.plugin.saveSettings(); }));
            new obsidian.Setting(containerEl)
                .setName('Model')
                .setDesc('e.g., gemini-1.5-flash, gemini-1.5-pro')
                .addText(t => t.setValue(this.plugin.settings.model)
                .onChange(async (v) => { this.plugin.settings.model = v; await this.plugin.saveSettings(); }));
        }
        else {
            new obsidian.Setting(containerEl)
                .setName('OpenAI API Key')
                .addText(t => t.setPlaceholder('sk-...')
                .setValue(this.plugin.settings.openaiApiKey || '')
                .onChange(async (v) => { this.plugin.settings.openaiApiKey = v; await this.plugin.saveSettings(); }));
            new obsidian.Setting(containerEl)
                .setName('OpenAI Base URL (optional)')
                .setDesc('Default: https://api.openai.com (override for Azure/OpenAI-compatible endpoints)')
                .addText(t => t.setPlaceholder('https://...')
                .setValue(this.plugin.settings.openaiBaseUrl || '')
                .onChange(async (v) => { this.plugin.settings.openaiBaseUrl = v; await this.plugin.saveSettings(); }));
            new obsidian.Setting(containerEl)
                .setName('Model')
                .setDesc('e.g., gpt-4o-mini')
                .addText(t => t.setValue(this.plugin.settings.model)
                .onChange(async (v) => { this.plugin.settings.model = v; await this.plugin.saveSettings(); }));
        }
        new obsidian.Setting(containerEl)
            .setName('System Prompt')
            .setDesc('Used to backfill mandatory metadata if custom prompt omits them. Kept provider-agnostic.')
            .addTextArea(t => t.setValue(this.plugin.settings.systemPrompt)
            .onChange(async (v) => { this.plugin.settings.systemPrompt = v; await this.plugin.saveSettings(); }));
        new obsidian.Setting(containerEl)
            .setName('Custom Prompt Template')
            .setDesc('Must include {{content}} placeholder. This text is what the model sees as the task.')
            .addTextArea(t => t.setValue(this.plugin.settings.customPromptTemplate)
            .onChange(async (v) => { this.plugin.settings.customPromptTemplate = v; await this.plugin.saveSettings(); }));
        new obsidian.Setting(containerEl)
            .setName('Required Metadata Keys')
            .setDesc('Comma-separated keys to enforce when missing (default: tags, links)')
            .addText(t => t.setValue(this.plugin.settings.requiredMetadataKeys.join(', '))
            .onChange(async (v) => {
            this.plugin.settings.requiredMetadataKeys = v.split(',').map(s => s.trim()).filter(Boolean);
            await this.plugin.saveSettings();
        }));
    }
}

function fillTemplate(tpl, content) {
    return tpl.replace(/\{\{\s*content\s*\}\}/gi, content);
}
function splitFrontmatter(text) {
    if (text.startsWith('---')) {
        const end = text.indexOf('\n---', 3);
        if (end !== -1) {
            const fmRaw = text.substring(3, end).trim();
            const body = text.substring(end + 4).replace(/^\n/, '');
            try {
                const fm = obsidian.parseYaml(fmRaw) || {};
                return { fm, body };
            }
            catch (e) {
                new obsidian.Notice('Warning: frontmatter parse failed, proceeding without changes.');
                return { fm: {}, body: text };
            }
        }
    }
    return { fm: {}, body: text };
}
function joinFrontmatter(fm, body) {
    const fmStr = obsidian.stringifyYaml(fm).trim();
    return fmStr && fmStr !== '{}' ? `---\n${fmStr}\n---\n\n${body}` : body;
}
function enforceMetadata(fm, metadata, requiredKeys) {
    const out = { ...(fm || {}) };
    const incoming = metadata || {};
    // accept only non-empty values from model
    for (const k of Object.keys(incoming)) {
        const v = incoming[k];
        if (v === undefined || v === null)
            continue;
        if (typeof v === 'string' && v.trim() === '')
            continue;
        if (Array.isArray(v) && v.length === 0)
            continue;
        out[k] = v;
    }
    // ensure required keys exist so Properties render
    for (const k of requiredKeys) {
        if (out[k] === undefined) {
            if (k === 'tags' || k === 'links')
                out[k] = [];
            else
                out[k] = '';
        }
    }
    // normalize arrays (unique, sorted optional)
    if (Array.isArray(out.tags))
        out.tags = Array.from(new Set(out.tags)).filter(Boolean);
    if (Array.isArray(out.links))
        out.links = Array.from(new Set(out.links)).filter(Boolean);
    return out;
}
function coerceJson(raw) {
    let txt = (raw || '').trim();
    // Strip ```json ... ``` fences if present
    const fence = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence)
        txt = fence[1].trim();
    // If still has extra prose, try to grab the last JSON object
    if (!txt.startsWith('{') || !txt.endsWith('}')) {
        const m = txt.match(/\{[\s\S]*\}/);
        if (m)
            txt = m[0];
    }
    // Sanitize common issues
    // – replace smart quotes
    txt = txt.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
    // – remove trailing commas before } or ]
    txt = txt.replace(/,\s*([}\]])/g, '$1');
    try {
        return JSON.parse(txt);
    }
    catch (e) {
        // As a last resort, try to find the *last* balanced object
        const last = txt.lastIndexOf('}');
        const first = txt.indexOf('{');
        if (first !== -1 && last !== -1 && last > first) {
            const slice = txt.slice(first, last + 1);
            return JSON.parse(slice);
        }
        throw e;
    }
}

/**
 * Gemini provider (Google Generative Language API v1beta)
 * Base URL default: https://generativelanguage.googleapis.com
 */
class GeminiProvider {
    constructor() {
        this.id = 'gemini';
        this.name = 'Google Gemini';
    }
    async getModels(_apiKey, baseUrl) {
        // Keep static list for now; you can implement the listing endpoint if needed.
        return [
            'gemini-2.5-pro',
            'gemini-2.5-flash'
        ];
    }
    async generate(apiKey, opts, baseUrl) {
        if (!apiKey)
            throw new Error('Gemini API key missing');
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
                temperature: 0, // make output deterministic
                response_mime_type: "application/json" // force JSON body
            }
        };
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (!res.ok)
            throw new Error(`Gemini error: ${res.status} ${res.statusText}`);
        const json = await res.json();
        // Extract text from parts (Gemini returns an array of parts)
        const parts = json?.candidates?.[0]?.content?.parts ?? [];
        const text = parts.map((p) => p?.text ?? '').filter(Boolean).join('\n');
        // Tolerant parse (handles fences, smart quotes, trailing commas, extra prose)
        const parsed = coerceJson(text);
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
class OpenAIProvider {
    constructor() {
        this.id = 'openai';
        this.name = 'OpenAI';
    }
    async getModels(_apiKey, _baseUrl) {
        // Static defaults; you can implement the /models call if desired.
        return [
            'gpt-4o-mini',
            'gpt-4o',
            'gpt-4.1-mini',
            'gpt-4.1'
        ];
    }
    async generate(apiKey, opts, baseUrl) {
        if (!apiKey)
            throw new Error('OpenAI API key missing');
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
                ]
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
        if (!res.ok)
            throw new Error(`OpenAI error: ${res.status} ${res.statusText}`);
        const json = await res.json();
        const text = json?.choices?.[0]?.message?.content || '';
        if (!text)
            throw new Error('OpenAI returned empty response');
        const parsed = coerceJson(text);
        if (!parsed || typeof parsed.content !== 'string') {
            throw new Error('Model did not return the required JSON with a string `content`.');
        }
        return parsed;
    }
}
const PROVIDERS = {
    gemini: new GeminiProvider(),
    openai: new OpenAIProvider()
};

function withoutFrontmatter(src) {
    if (src.startsWith('---')) {
        const end = src.indexOf('\n---', 3);
        if (end !== -1)
            return src.slice(end + 4).replace(/^\n/, '');
    }
    return src;
}
function splitByHeadings(text) {
    const lines = text.split(/\r?\n/);
    const out = [];
    let curHead;
    let buf = [];
    const flush = () => {
        if (buf.length)
            out.push({ heading: curHead, body: buf.join('\n').trim() });
        buf = [];
    };
    for (const ln of lines) {
        const h = ln.match(/^#{1,2}\s+(.*)$/);
        if (h) {
            flush();
            curHead = h[1].trim();
        }
        else {
            buf.push(ln);
        }
    }
    flush();
    return out.filter(s => s.body.length > 0);
}
function greedyChunk(body, minChars, targetChars, maxChars) {
    const parts = body.split(/\n\s*\n/); // paragraphs
    const chunks = [];
    let acc = '';
    let accStart = 0;
    let pos = 0;
    const pushAcc = () => {
        const text = acc.trim();
        if (text.length >= Math.min(40, minChars)) {
            chunks.push({ start: accStart, end: accStart + text.length, text });
        }
        acc = '';
    };
    for (const p of parts) {
        const para = (p + '\n\n');
        if (!acc)
            accStart = pos;
        if ((acc + para).length <= maxChars) {
            acc += para;
            if (acc.length >= targetChars) {
                pushAcc();
            }
        }
        else {
            if (acc.length >= minChars)
                pushAcc();
            // if para itself too large, hard-split
            if (para.length > maxChars) {
                for (let i = 0; i < para.length; i += maxChars) {
                    const slice = para.slice(i, i + maxChars);
                    chunks.push({ start: pos + i, end: pos + i + slice.length, text: slice.trim() });
                }
                acc = '';
            }
            else {
                acc = para;
                accStart = pos;
            }
        }
        pos += para.length;
    }
    if (acc.length)
        pushAcc();
    return chunks;
}
async function embedGemini(apiKey, text, baseUrl) {
    const root = (baseUrl?.replace(/\/$/, '') || 'https://generativelanguage.googleapis.com');
    const url = `${root}/v1beta/models/text-embedding-004:embedContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: { parts: [{ text }] } })
    });
    if (!res.ok) {
        const msg = await res.text().catch(() => '');
        throw new Error(`Embed failed ${res.status}: ${msg}`);
    }
    const json = await res.json();
    const v = json?.embedding?.values;
    if (!Array.isArray(v))
        throw new Error('No embedding.values in response');
    return v.map((x) => Number(x));
}
async function reindexVault(app, settings, outPath = '.obsidian/plugins/obsidian-ai-bridge/index.json') {
    if (!settings.geminiApiKey)
        throw new Error('Gemini API key missing');
    const roots = (settings.ragIncludeRoots || []).map(r => obsidian.normalizePath(r));
    const mdFiles = app.vault.getMarkdownFiles()
        .filter(f => roots.length === 0 || roots.some(r => f.path.startsWith(r + '/')));
    if (mdFiles.length === 0) {
        new obsidian.Notice('RAG indexer: no markdown files found in selected roots.');
    }
    const chunks = [];
    for (const f of mdFiles) {
        let raw = await app.vault.read(f);
        raw = withoutFrontmatter(raw);
        const sections = splitByHeadings(raw);
        let offsetBase = 0;
        for (const s of sections) {
            const pieces = greedyChunk(s.body, settings.ragMinChars, settings.ragTargetChars, settings.ragMaxChars);
            for (const piece of pieces) {
                const absStart = offsetBase + piece.start;
                const id = `${f.path}#${absStart}-${absStart + piece.text.length}`;
                try {
                    const vector = await embedGemini(settings.geminiApiKey, piece.text, settings.geminiBaseUrl);
                    chunks.push({
                        id,
                        path: f.path,
                        heading: s.heading,
                        start: absStart,
                        end: absStart + piece.text.length,
                        text: piece.text,
                        vector
                    });
                }
                catch (e) {
                    console.error('Embed error', f.path, e);
                }
            }
            offsetBase += s.body.length + 1;
        }
    }
    const index = {
        version: 1,
        model: 'text-embedding-004',
        updatedAt: Date.now(),
        chunks
    };
    const file = app.vault.getAbstractFileByPath(outPath);
    const payload = JSON.stringify(index);
    if (file)
        await app.vault.modify(file, payload);
    else
        await app.vault.create(outPath, payload);
    new obsidian.Notice(`RAG indexer: indexed ${chunks.length} chunks from ${mdFiles.length} files.`);
}

const VIEW_TYPE_RAG_CHAT = 'ai-bridge-rag-chat';
const DEFAULT_INDEX_PATH = '.obsidian/plugins/obsidian-ai-bridge/index.json';
function cosine(a, b) {
    let dot = 0, na = 0, nb = 0;
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    if (!na || !nb)
        return 0;
    return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
async function readJson(app, path) {
    const f = app.vault.getAbstractFileByPath(path);
    if (!f)
        return null;
    try {
        return JSON.parse(await app.vault.read(f));
    }
    catch {
        return null;
    }
}
class RagChatView extends obsidian.ItemView {
    constructor(leaf, settings) {
        super(leaf);
        this.settings = settings;
    }
    getViewType() { return VIEW_TYPE_RAG_CHAT; }
    getDisplayText() { return 'AI Bridge – RAG Chat'; }
    getIcon() { return 'message-square'; }
    async onOpen() {
        this.container = this.contentEl.createDiv({ cls: 'ai-rag-chat' });
        // Header
        const hdr = this.container.createDiv({ cls: 'ai-rag-header' });
        hdr.createEl('h3', { text: 'Ask your Vault' });
        const reBtn = hdr.createEl('button', { text: 'Reindex' });
        reBtn.onclick = async () => {
            new obsidian.Notice('RAG: indexing…', 0);
            try {
                await reindexVault(this.app, {
                    geminiApiKey: this.settings.geminiApiKey,
                    geminiBaseUrl: this.settings.geminiBaseUrl,
                    ragIncludeRoots: this.settings.ragIncludeRoots || [],
                    ragMinChars: this.settings.ragMinChars ?? 200,
                    ragTargetChars: this.settings.ragTargetChars ?? 800,
                    ragMaxChars: this.settings.ragMaxChars ?? 1200,
                }, this.settings.ragIndexPath || DEFAULT_INDEX_PATH);
                new obsidian.Notice('RAG: index complete');
            }
            catch (e) {
                console.error(e);
                new obsidian.Notice(`Index error: ${e.message || e}`);
            }
        };
        // Sample prompts row (optional)
        const samples = this.container.createDiv({ cls: 'ai-rag-samples' });
        ['who all were present in the agile setup call', 'what meetings discussed Clay Integration?'].forEach(s => {
            const btn = samples.createEl('button', { text: s });
            btn.onclick = () => ask(s);
        });
        // History / turns
        this.convo = await this.loadOrCreateConvo();
        const history = this.container.createDiv({ cls: 'ai-rag-history' });
        // Input
        const input = this.container.createDiv({ cls: 'ai-rag-input' });
        const ta = input.createEl('textarea', { attr: { rows: 3, placeholder: 'Ask a question…' } });
        const send = input.createEl('button');
        obsidian.setIcon(send, 'send');
        const renderTurns = async () => {
            history.empty();
            for (const t of this.convo.turns) {
                const row = history.createDiv({ cls: `turn ${t.role}` });
                if (t.role === 'assistant') {
                    await obsidian.MarkdownRenderer.render(this.app, t.content, row, '/', this);
                    if (t.citations?.length) {
                        const cites = row.createDiv({ cls: 'citations' });
                        cites.createEl('div', { text: 'Sources:' });
                        for (const link of t.citations) {
                            const a = cites.createEl('a', { cls: 'internal-link', text: link });
                            a.setAttr('data-href', link.replace(/^\[\[|\]\]$/g, ''));
                            a.onclick = (ev) => {
                                ev.preventDefault();
                                const target = a.getAttr('data-href');
                                const [path, hash] = target.split('#');
                                this.app.workspace.openLinkText(path, '/', false, { eState: { scroll: true, subpath: hash } });
                            };
                        }
                    }
                }
                else
                    row.createEl('pre', { text: t.content });
            }
            history.scrollTo(0, history.scrollHeight);
        };
        const ask = async (q) => {
            if (!q.trim())
                return;
            ta.setAttr('disabled', 'true');
            send.setAttr('disabled', 'true');
            this.convo.turns.push({ role: 'user', content: q });
            await this.persist();
            await renderTurns();
            try {
                // 1) load index
                const indexPath = this.settings.ragIndexPath || DEFAULT_INDEX_PATH;
                const idx = await readJson(this.app, indexPath);
                if (!idx || !Array.isArray(idx.chunks) || idx.chunks.length === 0) {
                    throw new Error('RAG index empty. Click Reindex first.');
                }
                // 2) embed query
                const embedModel = this.settings.embeddingsModel || 'text-embedding-004';
                const root = (this.settings.geminiBaseUrl?.replace(/\/$/, '')) || 'https://generativelanguage.googleapis.com';
                const embUrl = `${root}/v1beta/models/${encodeURIComponent(embedModel)}:embedContent?key=${encodeURIComponent(this.settings.geminiApiKey)}`;
                const embRes = await fetch(embUrl, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content: { parts: [{ text: q }] } })
                });
                if (!embRes.ok)
                    throw new Error(`Embedding error: ${embRes.status} ${embRes.statusText}`);
                const embJson = await embRes.json();
                const qv = embJson?.embedding?.values || [];
                if (!qv.length)
                    throw new Error('Empty query embedding.');
                // 3) retrieve topK
                const topK = Math.max(1, this.settings.ragTopK ?? 6);
                const scored = idx.chunks
                    .map(c => ({ c, s: cosine(c.vector || [], qv) }))
                    .sort((a, b) => b.s - a.s)
                    .slice(0, topK);
                // 4) build context with budget
                const ctxBudget = this.settings.ragMaxContextChars ?? 6000;
                let ctx = '';
                const citations = [];
                for (const { c } of scored) {
                    const wl = `[[${c.path}${c.heading ? `#${c.heading}` : ''}]]`;
                    const piece = `${wl}\n${c.text.trim()}`;
                    if ((ctx + '\n\n---\n\n' + piece).length > ctxBudget)
                        break;
                    ctx += (ctx ? '\n\n---\n\n' : '') + piece;
                    citations.push(wl);
                }
                // 5) build prompt with short history
                const histN = Math.max(2, Math.min(this.settings.ragHistoryLimit ?? 6, this.convo.turns.length));
                const recent = this.convo.turns.slice(-histN);
                const historyText = recent.map(t => `${t.role.toUpperCase()}: ${t.content}`).join('\n\n');
                const sys = (this.settings.systemPrompt || '').trim();
                const prompt = [
                    sys ? `SYSTEM:\n${sys}` : '',
                    `Answer using ONLY the CONTEXT. If unsure, say you are unsure.`,
                    `Return strict JSON: {"content":"<markdown>","metadata":{"links":["[[path#heading]]", ...]}}`,
                    `QUESTION:\n${q}`,
                    historyText ? `HISTORY:\n${historyText}` : '',
                    `CONTEXT:\n${ctx}`
                ].filter(Boolean).join('\n\n');
                // 6) call Gemini for the answer
                const genUrl = `${root}/v1beta/models/${encodeURIComponent(this.settings.model)}:generateContent?key=${encodeURIComponent(this.settings.geminiApiKey)}`;
                const res = await fetch(genUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        contents: [{ role: 'user', parts: [{ text: prompt }] }],
                        generationConfig: { temperature: 0.1, response_mime_type: 'application/json' }
                    })
                });
                if (!res.ok)
                    throw new Error(`Gemini error: ${res.status} ${res.statusText}`);
                const data = await res.json();
                const text = (data?.candidates?.[0]?.content?.parts || []).map((p) => p?.text || '').join('\n');
                // 7) robust parse
                let parsed = {};
                try {
                    parsed = JSON.parse(text);
                }
                catch {
                    const m = text.match(/\{[\s\S]*\}/);
                    if (m)
                        parsed = JSON.parse(m[0]);
                    else
                        parsed = { content: 'Sorry, could not parse model output.' };
                }
                const answer = parsed?.content || 'No answer.';
                // Prefer model-provided links; otherwise fall back to retrieved citations
                const cites = (parsed?.metadata?.links && parsed.metadata.links.length) ? parsed.metadata.links : citations;
                this.convo.turns.push({ role: 'assistant', content: answer, citations: cites });
                await this.persist();
                await renderTurns();
            }
            catch (e) {
                console.error(e);
                new obsidian.Notice(e.message || String(e));
            }
            finally {
                ta.removeAttribute('disabled');
                send.removeAttribute('disabled');
                ta.value = '';
                ta.focus();
            }
        };
        send.onclick = () => ask(ta.value);
        ta.onkeydown = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey))
            ask(ta.value); };
        await renderTurns();
    }
    async onClose() { this.contentEl.empty(); }
    // ---- persistence (plugin data)
    async loadOrCreateConvo() {
        const plugin = this.app.plugins.getPlugin('obsidian-ai-bridge');
        const all = (await plugin?.loadData()) || {};
        if (all.currentConvoId && all.convos?.[all.currentConvoId])
            return all.convos[all.currentConvoId];
        const id = String(Date.now());
        const convo = { id, title: 'New chat', turns: [], createdAt: Date.now(), updatedAt: Date.now() };
        await plugin?.saveData({ currentConvoId: id, convos: { [id]: convo } });
        return convo;
    }
    async persist() {
        const plugin = this.app.plugins.getPlugin('obsidian-ai-bridge');
        this.convo.updatedAt = Date.now();
        const all = (await plugin?.loadData()) || {};
        all.currentConvoId = this.convo.id;
        all.convos = all.convos || {};
        all.convos[this.convo.id] = this.convo;
        await plugin?.saveData(all);
    }
}

class AIBridgePlugin extends obsidian.Plugin {
    constructor() {
        super(...arguments);
        this.statusBarItemEl = null;
    }
    root() { return this.settings.projectsRoot || 'projects'; }
    async projectFolderExists(name) {
        const p = `${this.root()}/${name}`;
        return await this.app.vault.adapter.exists(p);
    }
    extractFirstWikiLink(text) {
        const m = text.match(/\[\[([^\]]+)\]\]/);
        return m ? m[1].trim() : null;
    }
    /**
     * Project resolution priority:
     * 1) frontmatter.project
     * 2) metadata.project
     * 3) metadata.links that already exist as projects/<name>
     * 4) first [[...]] in content that exists as a project folder
     * 5) Misc
     */
    async resolveProjectName(res, currentFullText) {
        const { fm } = splitFrontmatter(currentFullText);
        if (fm?.project && typeof fm.project === 'string' && fm.project.trim())
            return fm.project.trim();
        const metaProject = res.metadata?.project;
        if (metaProject && typeof metaProject === 'string' && metaProject.trim())
            return metaProject.trim();
        const linkNames = (res.metadata?.links || [])
            .map((s) => (s.match(/\[\[([^\]]+)\]\]/)?.[1] ?? '').trim())
            .filter(Boolean);
        for (const name of linkNames) {
            if (await this.projectFolderExists(name))
                return name;
        }
        const bodyLink = this.extractFirstWikiLink(res.content);
        if (bodyLink && await this.projectFolderExists(bodyLink))
            return bodyLink;
        return 'Misc';
    }
    escapeRegex(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
    asProjectIndexLink(name) {
        return `[[${this.root()}/${name}/index|${name}]]`;
    }
    /** If a link looks like [[Some Name]] and a project folder exists with that name,
     *  rewrite to [[projects/Some Name/index|Some Name]] */
    async normalizeWikiLinksToProjectIndex(text) {
        const re = /\[\[([^\]\|#]+)(?:#[^\|\]]*)?(?:\|[^\]]*)?\]\]/g; // [[target][|alias]][#heading]
        const parts = [];
        let m;
        while ((m = re.exec(text))) {
            const raw = m[0];
            const target = m[1].trim();
            if (!target)
                continue;
            if (await this.projectFolderExists(target)) {
                const replacement = this.asProjectIndexLink(target);
                parts.push({ start: m.index, end: m.index + raw.length, replacement });
            }
        }
        if (!parts.length)
            return text;
        // apply replacements right-to-left
        parts.sort((a, b) => b.start - a.start);
        let out = text;
        for (const p of parts) {
            out = out.slice(0, p.start) + p.replacement + out.slice(p.end);
        }
        return out;
    }
    /** Normalize a list of link strings for frontmatter */
    async normalizeFrontmatterLinks(links) {
        if (!Array.isArray(links) || !links.length)
            return [];
        const out = [];
        for (const l of links) {
            const nameMatch = l.match(/\[\[([^\]\|#]+)\]/);
            const name = (nameMatch?.[1] ?? l).trim();
            if (await this.projectFolderExists(name)) {
                out.push(this.asProjectIndexLink(name));
            }
            else {
                out.push(l);
            }
        }
        // de-dupe
        return Array.from(new Set(out));
    }
    async onload() {
        await this.loadSettings();
        this.addRibbonIcon('sparkles', 'AI Bridge: Run on Selection', async () => {
            await this.runOnSelection();
        });
        this.addCommand({
            id: 'ai-bridge-selection',
            name: 'Run Custom Prompt on Selection (replace selection)',
            editorCallback: async (editor) => await this.runOnSelection(editor),
        });
        this.addCommand({
            id: 'ai-bridge-whole-note',
            name: 'Run Custom Prompt on Whole Note (replace whole note)',
            editorCallback: async (editor) => await this.runOnWholeNote(editor),
        });
        this.addSettingTab(new BridgeSettingTab(this.app, this));
        this.statusBarItemEl = this.addStatusBarItem();
        this.statusBarItemEl.setText('');
        // RAG view registration
        // registration
        this.registerView(VIEW_TYPE_RAG_CHAT, (leaf) => new RagChatView(leaf, this.settings));
        // command to open the view
        this.addCommand({
            id: 'ai-bridge-open-rag-chat',
            name: 'RAG: Open Chat',
            callback: async () => {
                // Try to reuse an existing right leaf; otherwise force-create one.
                let leaf = this.app.workspace.getRightLeaf(false);
                if (!leaf) {
                    leaf = this.app.workspace.getRightLeaf(true);
                }
                if (!leaf) {
                    new obsidian.Notice('Could not open RAG chat (no workspace leaf available).');
                    return;
                }
                await leaf.setViewState({ type: VIEW_TYPE_RAG_CHAT, active: true });
                this.app.workspace.revealLeaf(leaf);
            }
        });
        this.addCommand({
            id: 'rag-reindex',
            name: 'RAG: Reindex vault',
            callback: async () => {
                new obsidian.Notice('RAG: indexing…', 0);
                try {
                    await reindexVault(this.app, {
                        geminiApiKey: this.settings.geminiApiKey,
                        geminiBaseUrl: this.settings.geminiBaseUrl,
                        ragIncludeRoots: this.settings.ragIncludeRoots,
                        ragMinChars: this.settings.ragMinChars,
                        ragTargetChars: this.settings.ragTargetChars,
                        ragMaxChars: this.settings.ragMaxChars,
                    });
                    new obsidian.Notice('RAG: index complete');
                }
                catch (e) {
                    console.error(e);
                    new obsidian.Notice(`RAG failed: ${e.message || e}`);
                }
            }
        });
    }
    onunload() { }
    async loadSettings() { this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData()); }
    async saveSettings() { await this.saveData(this.settings); }
    getProviderAndKey() {
        const provider = PROVIDERS[this.settings.providerId];
        if (!provider)
            throw new Error('Provider not found');
        const apiKey = this.settings.providerId === 'gemini'
            ? this.settings.geminiApiKey
            : this.settings.openaiApiKey;
        const baseUrl = this.settings.providerId === 'gemini'
            ? this.settings.geminiBaseUrl
            : this.settings.openaiBaseUrl;
        if (!apiKey)
            throw new Error('API key missing in settings');
        return { provider, apiKey, baseUrl };
    }
    getActiveEditor() {
        const view = this.app.workspace.getActiveViewOfType(obsidian.MarkdownView);
        return view?.editor ?? null;
    }
    getSelectionOrAll(editor) {
        const sel = editor.getSelection();
        if (sel && sel.length > 0)
            return { selection: true, text: sel };
        return { selection: false, text: editor.getValue() };
    }
    slugify(s) {
        return s.toLowerCase().replace(/[^a-z0-9\s-]/g, '').trim().replace(/\s+/g, '-').replace(/-+/g, '-');
    }
    ymd(date) {
        const y = date.getFullYear();
        const m = String(date.getMonth() + 1).padStart(2, '0');
        const d = String(date.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }
    firstH1(markdown) {
        const m = markdown.match(/^#\s+(.+)$/m);
        return m ? m[1].trim() : null;
    }
    async ensureProjectStructure(projectName) {
        const root = this.root();
        const projectFolder = `${root}/${projectName}`;
        const meetingsFolder = `${projectFolder}/meetings`;
        const indexPath = `${projectFolder}/index.md`;
        const a = this.app.vault.adapter;
        if (!(await a.exists(projectFolder)))
            await this.app.vault.createFolder(projectFolder);
        if (!(await a.exists(meetingsFolder)))
            await this.app.vault.createFolder(meetingsFolder);
        if (!(await a.exists(indexPath))) {
            const tpl = `# ${projectName}\n\n## Meetings\n`;
            await this.app.vault.create(indexPath, tpl);
        }
    }
    async appendToProjectIndex(projectName, fileBase, title, dateISO) {
        const indexPath = `${this.root()}/${projectName}/index.md`;
        const indexFile = this.app.vault.getAbstractFileByPath(indexPath);
        if (!indexFile)
            return;
        const current = await this.app.vault.read(indexFile);
        const line = `\n- ${dateISO} — [[meetings/${fileBase}|${title}]]`;
        if (!current.includes(`[[meetings/${fileBase}`)) {
            await this.app.vault.modify(indexFile, current + line);
        }
    }
    async moveAndRenameToProject(projectName, desiredTitle) {
        const file = this.app.workspace.getActiveFile();
        if (!file)
            return null;
        const date = new Date(file.stat.ctime || Date.now());
        const datePrefix = this.ymd(date);
        const slug = this.slugify(desiredTitle || file.basename);
        const base = `${datePrefix}-${slug}`;
        const target = `${this.root()}/${projectName}/meetings/${base}.md`;
        await this.app.fileManager.renameFile(file, target);
        return { base, target, dateISO: datePrefix };
    }
    async postProcessAfterAI(res) {
        const file = this.app.workspace.getActiveFile();
        if (!file)
            return;
        const currentText = await this.app.vault.read(file);
        const title = res.metadata?.title || this.firstH1(res.content) || file.basename;
        const projectName = await this.resolveProjectName(res, currentText);
        await this.ensureProjectStructure(projectName);
        const moved = await this.moveAndRenameToProject(projectName, title);
        if (moved)
            await this.appendToProjectIndex(projectName, moved.base, title, moved.dateISO);
        const targetPath = moved?.target || file.path;
        const targetFile = this.app.vault.getAbstractFileByPath(targetPath);
        const afterMoveText = await this.app.vault.read(targetFile);
        const { fm } = splitFrontmatter(afterMoveText);
        // 1) Normalize inline wiki-links in the AI body
        const normalizedBody = await this.normalizeWikiLinksToProjectIndex(res.content);
        // 2) Normalize frontmatter links (respect model-provided metadata first)
        const modelLinks = Array.isArray(res.metadata?.links) ? res.metadata.links : [];
        const normalizedLinks = await this.normalizeFrontmatterLinks(modelLinks);
        // 3) Build final frontmatter
        const merged = enforceMetadata({ ...fm, title, subtitle: 'Meeting Notes', project: projectName, links: normalizedLinks }, { ...res.metadata, links: normalizedLinks }, // ensure links are the normalized ones
        this.settings.requiredMetadataKeys);
        const finalDoc = joinFrontmatter(merged, normalizedBody);
        await this.app.vault.modify(targetFile, finalDoc);
    }
    async runOnSelection(editor) {
        const ed = editor || this.getActiveEditor();
        if (!ed)
            return new obsidian.Notice('No active editor');
        const { selection, text } = this.getSelectionOrAll(ed);
        const busy = new obsidian.Notice('✨ AI Bridge: running...', 0);
        this.statusBarItemEl?.setText('⏳ AI Bridge...');
        try {
            const { provider, apiKey, baseUrl } = this.getProviderAndKey();
            const custom = fillTemplate(this.settings.customPromptTemplate, text);
            const res = await provider.generate(apiKey, {
                model: this.settings.model,
                systemPrompt: this.settings.systemPrompt,
                customPrompt: custom,
                content: text
            }, baseUrl);
            if (selection) {
                ed.replaceSelection(res.content);
            }
            else {
                ed.setValue(res.content);
            }
            await this.postProcessAfterAI(res);
            new obsidian.Notice('✅ AI Bridge: selection updated and organized');
        }
        catch (e) {
            console.error(e);
            new obsidian.Notice(`❌ AI Bridge error: ${e.message || e}`);
            this.statusBarItemEl?.setText('❌ Error');
        }
        finally {
            busy.hide();
            setTimeout(() => this.statusBarItemEl?.setText(''), 1500);
        }
    }
    async runOnWholeNote(editor) {
        const ed = editor || this.getActiveEditor();
        if (!ed)
            return new obsidian.Notice('No active editor');
        const busy = new obsidian.Notice('✨ AI Bridge: running...', 0);
        this.statusBarItemEl?.setText('⏳ AI Bridge...');
        try {
            const full = ed.getValue();
            const { fm, body } = splitFrontmatter(full);
            const { provider, apiKey, baseUrl } = this.getProviderAndKey();
            const custom = fillTemplate(this.settings.customPromptTemplate, body);
            const res = await provider.generate(apiKey, {
                model: this.settings.model,
                systemPrompt: this.settings.systemPrompt,
                customPrompt: custom,
                content: body
            }, baseUrl);
            await this.postProcessAfterAI(res);
            new obsidian.Notice('✅ AI Bridge: whole note updated and organized');
        }
        catch (e) {
            console.error(e);
            new obsidian.Notice(`❌ AI Bridge error: ${e.message || e}`);
            this.statusBarItemEl?.setText('❌ Error');
        }
        finally {
            busy.hide();
            setTimeout(() => this.statusBarItemEl?.setText(''), 1500);
        }
    }
}

module.exports = AIBridgePlugin;
//# sourceMappingURL=main.js.map
