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

const VERSION = 1;
function globToRegex(glob) {
    const cleaned = glob.replace(/\\/g, '/');
    const escaped = cleaned.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    const pattern = escaped
        .replace(/\*\*/g, '::DOUBLE_STAR::')
        .replace(/\*/g, '[^/]*')
        .replace(/::DOUBLE_STAR::/g, '.*')
        .replace(/\?/g, '[^/]');
    return new RegExp(`^${pattern}$`, 'i');
}
class Indexer {
    constructor(app, opts) {
        this.app = app;
        this.opts = opts;
        this.includeMatchers = (opts.include?.length ? opts.include : ['**/*']).map(globToRegex);
        this.excludeMatchers = (opts.exclude || []).map(globToRegex);
    }
    async embed(text) {
        const root = (this.opts.baseUrl?.replace(/\/$/, '')) || 'https://generativelanguage.googleapis.com';
        const url = `${root}/v1beta/models/${encodeURIComponent(this.opts.embModel)}:embedContent?key=${encodeURIComponent(this.opts.apiKey)}`;
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: { parts: [{ text }] } })
        });
        if (!res.ok)
            throw new Error(`Embedding error: ${res.status} ${res.statusText}`);
        const json = await res.json();
        return json?.embedding?.values || [];
    }
    shouldInclude(path) {
        const p = obsidian.normalizePath(path);
        const inc = this.includeMatchers.some(re => re.test(p));
        const exc = this.excludeMatchers.some(re => re.test(p));
        return inc && !exc;
    }
    async chunkFile(file) {
        const text = await this.app.vault.read(file);
        const size = this.opts.chunk;
        const overlap = this.opts.overlap;
        const chunks = [];
        for (let i = 0; i < text.length; i += (size - overlap)) {
            const start = i;
            const end = Math.min(text.length, i + size);
            const slice = text.slice(start, end);
            const vector = await this.embed(slice);
            chunks.push({
                id: `${file.path}#${start}`,
                path: file.path,
                start, end,
                text: slice,
                vector
            });
            if (end === text.length)
                break;
        }
        return chunks;
    }
    async enumerateFiles() {
        const files = this.app.vault.getMarkdownFiles();
        return files.filter(f => this.shouldInclude(f.path));
    }
    async writeIndex(index) {
        const path = obsidian.normalizePath(this.opts.indexPath);
        const tmp = obsidian.normalizePath(this.opts.indexPath + '.tmp');
        const adapter = this.app.vault.adapter;
        await adapter.write(tmp, JSON.stringify(index));
        if (await adapter.exists(path))
            await adapter.remove(path);
        await adapter.rename(tmp, path); // 👈 atomic-ish write
    }
    async rebuild() {
        const files = await this.enumerateFiles();
        const chunks = [];
        const indexedPaths = new Set();
        const skippedPaths = [];
        for (const f of files) {
            const c = await this.chunkFile(f);
            chunks.push(...c);
            if (c.length > 0)
                indexedPaths.add(f.path);
            else
                skippedPaths.push(f.path);
        }
        const index = {
            version: VERSION,
            model: this.opts.embModel,
            updatedAt: Date.now(),
            chunks,
            stats: {
                totalFiles: files.length,
                indexedFiles: indexedPaths.size,
                skippedFiles: skippedPaths.length,
                skippedPaths,
                chunkCount: chunks.length
            }
        };
        await this.writeIndex(index);
    }
    // For now, just alias to rebuild (you can make this smarter later)
    async incremental() {
        await this.rebuild();
    }
}
class Retriever {
    constructor(app, indexPath) {
        this.app = app;
        this.indexPath = indexPath;
        this.idx = { version: VERSION, model: '', updatedAt: 0, chunks: [] };
    }
    async reload() {
        const path = obsidian.normalizePath(this.indexPath);
        const adapter = this.app.vault.adapter;
        if (!(await adapter.exists(path))) {
            this.idx = { version: VERSION, model: '', updatedAt: 0, chunks: [] };
            return;
        }
        try {
            const raw = await adapter.read(path);
            this.idx = JSON.parse(raw);
        }
        catch {
            this.idx = { version: VERSION, model: '', updatedAt: 0, chunks: [] };
        }
    }
    getStats() {
        const stats = this.idx.stats;
        return {
            totalChunks: this.idx.chunks.length,
            updatedAt: this.idx.updatedAt,
            totalFiles: stats?.totalFiles ?? null,
            indexedFiles: stats?.indexedFiles ?? null,
            skippedFiles: stats?.skippedFiles ?? null,
            skippedPaths: stats?.skippedPaths ?? []
        };
    }
    // cosine similarity
    static cos(a, b) {
        let dot = 0, na = 0, nb = 0;
        const n = Math.min(a.length, b.length);
        for (let i = 0; i < n; i++) {
            dot += a[i] * b[i];
            na += a[i] * a[i];
            nb += b[i] * b[i];
        }
        return dot / (Math.sqrt(na) * Math.sqrt(nb) + 1e-8);
    }
    async topK(queryVec, k) {
        const scored = this.idx.chunks.map(c => ({ score: Retriever.cos(queryVec, c.vector), ...c }));
        scored.sort((x, y) => y.score - x.score);
        return scored.slice(0, Math.max(1, k));
    }
}

const VIEW_TYPE_RAG_CHAT = 'ai-bridge-rag-chat';
class RagChatView extends obsidian.ItemView {
    constructor(leaf, settings) {
        super(leaf);
        this.settings = settings;
        this.convos = {};
        this.currentConvoId = null;
        this.isAnswering = false;
        this.sidebarCollapsed = false;
        this.lastIndexRefresh = 0;
        this.indexRefreshCooldownMs = 60000; // debounce incremental rebuilds
        this.indexer = new Indexer(this.app, {
            include: settings.ragInclude,
            exclude: settings.ragExclude,
            chunk: settings.ragChunkSize,
            overlap: settings.ragChunkOverlap,
            embModel: settings.embeddingsModel,
            apiKey: settings.geminiApiKey,
            baseUrl: settings.geminiBaseUrl,
            indexPath: settings.ragIndexPath
        });
        this.retriever = new Retriever(this.app, settings.ragIndexPath);
    }
    formatIndexStatus(stats) {
        if (!stats.totalChunks)
            return 'Index empty';
        const chunkPart = `${stats.totalChunks.toLocaleString()} chunks`;
        const filePart = stats.indexedFiles != null ? ` • ${stats.indexedFiles.toLocaleString()} indexed files` : '';
        const skippedPart = stats.skippedFiles ? ` • ${stats.skippedFiles.toLocaleString()} unindexed` : '';
        const updatedPart = stats.updatedAt ? ` • updated ${new Date(stats.updatedAt).toLocaleTimeString()}` : '';
        return `Indexed ${chunkPart}${filePart}${skippedPart}${updatedPart}`;
    }
    buildSkippedTooltip(paths) {
        if (!paths.length)
            return 'All included files indexed';
        const preview = paths.slice(0, 6).map(p => `• ${p}`).join('\n');
        const remaining = paths.length - Math.min(paths.length, 6);
        return remaining > 0
            ? `Unindexed files:\n${preview}\n• …and ${remaining} more`
            : `Unindexed files:\n${preview}`;
    }
    updateStatsDisplay(stats) {
        this.lastStats = stats;
        const total = stats.totalFiles != null ? stats.totalFiles.toLocaleString() : '—';
        const indexed = stats.indexedFiles != null ? stats.indexedFiles.toLocaleString() : '—';
        const skipped = stats.skippedFiles != null ? stats.skippedFiles.toLocaleString() : '0';
        this.statTotalEl?.setText(total);
        this.statIndexedEl?.setText(indexed);
        this.statSkippedEl?.setText(skipped);
        if (this.statSkippedWrap) {
            const hasSkipped = (stats.skippedFiles ?? 0) > 0;
            if (hasSkipped) {
                this.statSkippedWrap.setAttr('data-clickable', 'true');
                this.statSkippedWrap.setAttr('role', 'button');
                this.statSkippedWrap.setAttr('tabindex', '0');
                this.statSkippedWrap.removeAttribute('aria-disabled');
                this.statSkippedWrap.setAttr('title', this.buildSkippedTooltip(stats.skippedPaths ?? []));
            }
            else {
                this.statSkippedWrap.removeAttribute('data-clickable');
                this.statSkippedWrap.removeAttribute('role');
                this.statSkippedWrap.setAttr('tabindex', '-1');
                this.statSkippedWrap.setAttr('aria-disabled', 'true');
                this.statSkippedWrap.setAttr('title', 'All included files indexed');
            }
        }
        if (this.statusEl)
            this.statusEl.setText(this.formatIndexStatus(stats));
    }
    ensureStyles() {
        if (document.head.querySelector('#ai-bridge-rag-styles'))
            return;
        this.styleEl = document.head.createEl('style', { attr: { id: 'ai-bridge-rag-styles' } });
        this.styleEl.textContent = `
      .ai-rag-chat {
        height: 100%;
        width: 100%;
        min-height: 0;
        min-width: 0;
        background: var(--background-primary);
        color: var(--text-normal);
        display: flex;
      }
      .ai-rag-layout {
        display: grid;
        grid-template-columns: 280px 1fr;
        gap: 1rem;
        height: 100%;
        width: 100%;
        padding: 1.1rem;
        box-sizing: border-box;
      }
      .ai-rag-sidebar {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        padding: 0.85rem;
        border-radius: 1rem;
        background: var(--background-secondary);
        box-shadow: var(--shadow-s);
        overflow: hidden;
      }
      .ai-rag-sidebar .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
      }
      .ai-rag-sidebar .header h4 {
        font-size: 0.95rem;
        font-weight: 600;
        margin: 0;
      }
      .ai-rag-sidebar .header .actions {
        display: flex;
        gap: 0.45rem;
      }
      .ai-rag-sidebar .header button {
        display: flex;
        align-items: center;
        gap: 0.35rem;
        font-size: 0.75rem;
        border: 1px solid var(--background-modifier-border);
        background: transparent;
        color: var(--text-normal);
        padding: 0.35rem 0.6rem;
        border-radius: 0.6rem;
        transition: background 120ms ease, border 120ms ease;
      }
      .ai-rag-sidebar .header button:hover {
        background: var(--background-modifier-hover);
        border-color: var(--interactive-accent);
        color: var(--interactive-accent);
      }
      .ai-rag-history-list {
        display: flex;
        flex-direction: column;
        gap: 0.35rem;
        overflow-y: auto;
        padding-right: 0.25rem;
        min-height: 0;
      }
      .ai-rag-convo-item {
        position: relative;
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 0.6rem;
        align-items: center;
        padding: 0.55rem 0.7rem;
        border-radius: 0.85rem;
        cursor: pointer;
        background: transparent;
        border: 1px solid transparent;
        transition: background 160ms ease, border 160ms ease;
      }
      .ai-rag-convo-item:hover {
        background: var(--background-modifier-hover);
      }
      .ai-rag-convo-item.active {
        background: var(--background-modifier-hover);
        border-color: var(--interactive-accent);
      }
      .ai-rag-convo-icon {
        width: 1.9rem;
        height: 1.9rem;
        border-radius: 0.55rem;
        display: grid;
        place-items: center;
        background: var(--background-primary);
        color: var(--interactive-accent);
        box-shadow: var(--shadow-s);
      }
      .ai-rag-convo-item .title {
        font-weight: 600;
        font-size: 0.82rem;
        margin: 0;
        line-height: 1.2;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ai-rag-convo-item .meta {
        font-size: 0.7rem;
        color: var(--text-muted);
      }
      .ai-rag-convo-item .meta + .meta {
        margin-top: 0.15rem;
      }
      .ai-rag-convo-item .meta-wrap {
        display: flex;
        flex-direction: column;
        gap: 0.15rem;
        min-width: 0;
      }
      .ai-rag-convo-delete {
        position: absolute;
        top: 0.25rem;
        right: 0.25rem;
        background: transparent;
        border: none;
        color: var(--text-muted);
        padding: 0.15rem;
        border-radius: 0.4rem;
      }
      .ai-rag-convo-delete:hover {
        color: var(--text-normal);
        background: var(--background-modifier-hover);
      }
      .ai-rag-main {
        display: flex;
        flex-direction: column;
        gap: 0.9rem;
        height: 100%;
        min-height: 0;
        min-width: 0;
      }
      .ai-rag-chat.collapsed .ai-rag-layout {
        grid-template-columns: 1fr;
      }
      .ai-rag-chat.collapsed .ai-rag-sidebar {
        display: none;
      }
      .ai-rag-chat.collapsed .ai-rag-header button.new-chat-main {
        display: inline-flex;
      }
      .ai-rag-header {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 0.85rem;
        padding: 0.85rem 1rem;
        border-radius: 1rem;
        background: var(--background-secondary);
        box-shadow: var(--shadow-s);
      }
      .ai-rag-header-left {
        display: flex;
        align-items: center;
        gap: 0.65rem;
        flex: 1 1 auto;
        min-width: 0;
      }
      .ai-rag-title-stack {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        flex: 1 1 auto;
        min-width: 0;
      }
      .ai-rag-title {
        flex: 1;
        border: none;
        background: transparent;
        color: inherit;
        font-size: 1.05rem;
        font-weight: 600;
        min-width: 0;
      }
      .ai-rag-title:focus {
        outline: none;
        border-bottom: 1px solid var(--interactive-accent);
      }
      .ai-rag-status {
        font-size: 0.75rem;
        color: var(--text-muted);
        min-width: 0;
      }
      .ai-rag-header button {
        border: 1px solid var(--background-modifier-border);
        background: transparent;
        color: var(--text-normal);
        padding: 0.3rem 0.8rem;
        border-radius: 0.65rem;
        transition: background 120ms ease, border 120ms ease, color 120ms ease;
      }
      .ai-rag-header button:hover {
        border-color: var(--interactive-accent);
        color: var(--interactive-accent);
        background: var(--background-modifier-hover);
      }
      .ai-rag-header button.ai-rag-toggle {
        padding: 0.35rem;
        width: 2.3rem;
        height: 2.3rem;
        display: grid;
        place-items: center;
      }
      .ai-rag-header button.new-chat-main {
        display: none;
        align-items: center;
        gap: 0.35rem;
      }
      .ai-rag-header-right {
        display: flex;
        align-items: center;
        gap: 0.85rem;
        flex-wrap: wrap;
        justify-content: flex-end;
        min-width: 0;
      }
      .ai-rag-header-stats {
        display: flex;
        align-items: center;
        gap: 0.85rem;
        flex-wrap: wrap;
      }
      .ai-rag-header-stat {
        display: flex;
        flex-direction: column;
        font-size: 0.72rem;
        color: var(--text-muted);
        min-width: 4.5rem;
      }
      .ai-rag-header-stat strong {
        font-size: 0.95rem;
        color: var(--text-normal);
        font-variant-numeric: tabular-nums;
      }
      .ai-rag-header-stat[data-clickable="true"] {
        cursor: pointer;
        text-decoration: underline dotted;
        text-underline-offset: 0.2rem;
      }
      .ai-rag-header-stat[data-clickable="true"]:focus-visible {
        outline: 2px solid var(--interactive-accent);
        outline-offset: 2px;
      }
      .ai-rag-history {
        flex: 1;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 1.1rem;
        padding: 0 0.5rem 0.5rem 0.5rem;
        min-width: 0;
      }
      .ai-rag-turn {
        display: flex;
        width: 100%;
      }
      .ai-rag-turn-inner {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 0.75rem;
        width: 100%;
        max-width: min(70ch, 100%);
      }
      .ai-rag-turn.assistant .ai-rag-turn-inner {
        justify-items: start;
      }
      .ai-rag-turn.user {
        justify-content: flex-end;
      }
      .ai-rag-turn.user .ai-rag-turn-inner {
        justify-items: end;
      }
      .ai-rag-turn-avatar {
        width: 2.4rem;
        height: 2.4rem;
        border-radius: 0.75rem;
        background: var(--background-secondary);
        display: grid;
        place-items: center;
        font-size: 0.95rem;
        font-weight: 600;
        color: var(--interactive-accent);
        box-shadow: var(--shadow-s);
      }
      .ai-rag-turn-avatar[data-role="assistant"] {
        background: var(--interactive-accent);
        color: var(--text-on-accent);
      }
      .ai-rag-turn.user .ai-rag-turn-avatar {
        order: 2;
      }
      .ai-rag-turn-body {
        display: flex;
        flex-direction: column;
        gap: 0.6rem;
      }
      .ai-rag-turn-meta {
        display: flex;
        align-items: baseline;
        gap: 0.5rem;
        font-size: 0.75rem;
        color: var(--text-muted);
      }
      .ai-rag-turn-meta .role {
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.04rem;
        font-size: 0.72rem;
      }
      .ai-rag-turn .bubble {
        width: 100%;
        border-radius: 1rem;
        padding: 0.95rem 1.1rem;
        box-shadow: var(--shadow-l);
        background: var(--background-secondary);
        backdrop-filter: blur(6px);
        line-height: 1.55;
        user-select: text;
        cursor: text;
        word-break: break-word;
      }
      .ai-rag-turn.user .bubble {
        background: var(--background-primary);
        color: var(--text-normal);
        border: 1px solid var(--background-modifier-border);
        border-bottom-right-radius: 0.45rem;
        white-space: pre-wrap;
        box-shadow: var(--shadow-s);
      }
      .ai-rag-turn.assistant .bubble {
        border-bottom-left-radius: 0.45rem;
      }
      .ai-rag-turn .citations {
        margin-top: 0.6rem;
        font-size: 0.8rem;
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
      }
      .ai-rag-turn-actions {
        display: flex;
        align-items: center;
        gap: 0.4rem;
      }
      .ai-rag-turn-actions button {
        border: none;
        background: transparent;
        color: var(--text-muted);
        padding: 0.25rem 0.35rem;
        border-radius: 0.5rem;
        display: grid;
        place-items: center;
      }
      .ai-rag-turn-actions button:hover {
        color: var(--interactive-accent);
        background: var(--background-modifier-hover);
      }
      .ai-rag-turn.typing .bubble {
        display: inline-flex;
        gap: 0.35rem;
        align-items: center;
      }
      .ai-rag-typing-dot {
        width: 0.5rem;
        height: 0.5rem;
        border-radius: 50%;
        background: var(--text-muted);
        opacity: 0.4;
        animation: ai-rag-bounce 1.4s infinite ease-in-out;
      }
      .ai-rag-typing-dot:nth-child(2) { animation-delay: 0.2s; }
      .ai-rag-typing-dot:nth-child(3) { animation-delay: 0.4s; }
      @keyframes ai-rag-bounce {
        0%, 80%, 100% { transform: scale(0.6); opacity: 0.25; }
        40% { transform: scale(1); opacity: 0.75; }
      }
      .ai-rag-input-shell {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        padding: 0.75rem 1rem 1rem;
        background: var(--background-secondary);
        border-radius: 1rem;
        box-shadow: var(--shadow-s);
      }
      .ai-rag-input-control {
        position: relative;
        display: grid;
        grid-template-columns: auto 1fr auto;
        align-items: center;
        gap: 0.75rem;
        border: 1px solid var(--background-modifier-border);
        border-radius: 0.9rem;
        padding: 0.6rem 0.75rem;
        background: var(--background-primary);
      }
      .ai-rag-input-control textarea {
        width: 100%;
        border: none;
        background: transparent;
        color: inherit;
        resize: vertical;
        min-height: 2.2rem;
        max-height: 10rem;
        font-size: 0.95rem;
        line-height: 1.5;
      }
      .ai-rag-input-control textarea:focus {
        outline: none;
      }
      .ai-rag-input-attach,
      .ai-rag-input-send {
        width: 2.35rem;
        height: 2.35rem;
        border-radius: 0.7rem;
        display: grid;
        place-items: center;
        border: none;
        background: transparent;
        color: var(--text-muted);
        transition: background 120ms ease, color 120ms ease;
      }
      .ai-rag-input-attach:hover,
      .ai-rag-input-send:hover {
        color: var(--interactive-accent);
        background: var(--background-modifier-hover);
      }
      .ai-rag-input-send {
        background: var(--interactive-accent);
        color: var(--text-on-accent);
      }
      .ai-rag-input-send[disabled] {
        opacity: 0.6;
        cursor: not-allowed;
      }
      .ai-rag-input-disclaimer {
        text-align: center;
        font-size: 0.72rem;
        color: var(--text-muted);
      }
      .ai-rag-hidden {
        display: none !important;
      }
      @media (max-width: 960px) {
        .ai-rag-layout {
          grid-template-columns: 1fr;
          grid-template-rows: auto 1fr;
        }
        .ai-rag-sidebar {
          order: -1;
          flex-direction: column;
          max-height: 35vh;
          overflow-y: auto;
        }
        .ai-rag-header button.new-chat-main {
          display: inline-flex;
        }
        .ai-rag-chat.collapsed .ai-rag-sidebar {
          display: none;
        }
      }
      @media (max-width: 640px) {
        .ai-rag-header {
          padding: 0.75rem;
        }
        .ai-rag-input-shell {
          padding: 0.6rem 0.75rem 0.85rem;
        }
        .ai-rag-turn-inner {
          gap: 0.6rem;
        }
        .ai-rag-turn-avatar {
          width: 2.1rem;
          height: 2.1rem;
          border-radius: 0.65rem;
          font-size: 0.85rem;
        }
      }
    `;
    }
    getViewType() { return VIEW_TYPE_RAG_CHAT; }
    getDisplayText() { return 'AI Bridge – RAG Chat'; }
    getIcon() { return 'message-square'; }
    async onOpen() {
        this.ensureStyles();
        const root = this.contentEl.createDiv({ cls: 'ai-rag-chat' });
        this.container = root;
        const layout = root.createDiv({ cls: 'ai-rag-layout' });
        const sidebar = layout.createDiv({ cls: 'ai-rag-sidebar' });
        const main = layout.createDiv({ cls: 'ai-rag-main' });
        await this.loadConvos();
        const sidebarHeader = sidebar.createDiv({ cls: 'header' });
        sidebarHeader.createEl('h4', { text: 'History' });
        const headerActions = sidebarHeader.createDiv({ cls: 'actions' });
        const newBtn = headerActions.createEl('button');
        obsidian.setIcon(newBtn, 'plus');
        newBtn.createSpan({ text: 'New chat' });
        this.historyListEl = sidebar.createDiv({ cls: 'ai-rag-history-list' });
        const header = main.createDiv({ cls: 'ai-rag-header' });
        const headerLeft = header.createDiv({ cls: 'ai-rag-header-left' });
        const toggleBtn = headerLeft.createEl('button', { cls: 'ai-rag-toggle', attr: { 'aria-label': 'Hide history' } });
        obsidian.setIcon(toggleBtn, 'chevron-left');
        const titleStack = headerLeft.createDiv({ cls: 'ai-rag-title-stack' });
        const titleInput = titleStack.createEl('input', { cls: 'ai-rag-title', attr: { placeholder: 'Chat title' } });
        const status = titleStack.createSpan({ cls: 'ai-rag-status', text: '' });
        this.statusEl = status;
        const headerRight = header.createDiv({ cls: 'ai-rag-header-right' });
        const newBtnMain = headerRight.createEl('button', { cls: 'new-chat-main' });
        obsidian.setIcon(newBtnMain, 'plus');
        newBtnMain.createSpan({ text: 'New chat' });
        const statsWrap = headerRight.createDiv({ cls: 'ai-rag-header-stats' });
        const totalStat = statsWrap.createDiv({ cls: 'ai-rag-header-stat' });
        this.statTotalEl = totalStat.createEl('strong', { text: '—' });
        totalStat.createSpan({ text: 'Total' });
        const indexedStat = statsWrap.createDiv({ cls: 'ai-rag-header-stat' });
        this.statIndexedEl = indexedStat.createEl('strong', { text: '—' });
        indexedStat.createSpan({ text: 'Indexed' });
        const skippedStat = statsWrap.createDiv({ cls: 'ai-rag-header-stat' });
        this.statSkippedEl = skippedStat.createEl('strong', { text: '0' });
        skippedStat.createSpan({ text: 'Unindexed' });
        this.statSkippedWrap = skippedStat;
        skippedStat.setAttr('tabindex', '-1');
        skippedStat.onclick = () => {
            const skipped = this.lastStats?.skippedPaths || [];
            if (!skipped.length)
                return;
            new obsidian.Notice(this.buildSkippedTooltip(skipped), 8000);
        };
        skippedStat.onkeydown = (ev) => {
            if (ev.key === 'Enter' || ev.key === ' ') {
                if (!this.lastStats?.skippedPaths?.length)
                    return;
                ev.preventDefault();
                skippedStat.click();
            }
        };
        const reindexBtn = headerRight.createEl('button', { text: 'Reindex' });
        const history = main.createDiv({ cls: 'ai-rag-history' });
        const inputShell = main.createDiv({ cls: 'ai-rag-input-shell' });
        const inputControl = inputShell.createDiv({ cls: 'ai-rag-input-control' });
        const attachBtn = inputControl.createEl('button', { cls: 'ai-rag-input-attach', attr: { 'aria-label': 'Attach context' } });
        obsidian.setIcon(attachBtn, 'paperclip');
        const ta = inputControl.createEl('textarea', { attr: { rows: 3, placeholder: 'Ask a question… (Ctrl/Cmd+Enter to send)' } });
        const send = inputControl.createEl('button', { cls: 'ai-rag-input-send', attr: { 'aria-label': 'Send message' } });
        obsidian.setIcon(send, 'send');
        inputShell.createSpan({ cls: 'ai-rag-input-disclaimer', text: 'AI can make mistakes. Review important details.' });
        reindexBtn.onclick = async () => {
            const n = new obsidian.Notice('Reindexing vault…', 0);
            try {
                await this.indexer.rebuild();
                await this.retriever.reload();
                const s = this.retriever.getStats();
                this.updateStatsDisplay(s);
                this.lastIndexRefresh = s.updatedAt ?? Date.now();
                new obsidian.Notice(`Index rebuilt (${s.totalChunks.toLocaleString()} chunks).`);
            }
            catch (e) {
                new obsidian.Notice(e.message || String(e));
            }
            finally {
                n.hide();
            }
        };
        await this.retriever.reload();
        const stats0 = this.retriever.getStats();
        this.updateStatsDisplay(stats0);
        if (stats0.totalChunks === 0) {
            new obsidian.Notice('RAG index empty. Click Reindex first.');
        }
        this.lastIndexRefresh = stats0.updatedAt || 0;
        const updateTitleInput = () => {
            titleInput.value = this.convo.title || 'New chat';
        };
        updateTitleInput();
        const applySidebarState = () => {
            this.container.toggleClass('collapsed', this.sidebarCollapsed);
            obsidian.setIcon(toggleBtn, this.sidebarCollapsed ? 'chevron-right' : 'chevron-left');
            toggleBtn.setAttr('aria-label', this.sidebarCollapsed ? 'Show history' : 'Hide history');
            toggleBtn.setAttr('title', this.sidebarCollapsed ? 'Show history' : 'Hide history');
            newBtn.toggleClass('ai-rag-hidden', this.sidebarCollapsed);
            newBtnMain.toggleClass('ai-rag-hidden', !this.sidebarCollapsed);
        };
        applySidebarState();
        const renderSidebar = async () => {
            if (!this.historyListEl)
                return;
            this.historyListEl.empty();
            const ordered = Object.values(this.convos).sort((a, b) => b.updatedAt - a.updatedAt);
            for (const convo of ordered) {
                const item = this.historyListEl.createDiv({ cls: `ai-rag-convo-item${convo.id === this.currentConvoId ? ' active' : ''}` });
                const icon = item.createDiv({ cls: 'ai-rag-convo-icon' });
                obsidian.setIcon(icon, 'message-circle');
                const metaWrap = item.createDiv({ cls: 'meta-wrap' });
                metaWrap.createDiv({ cls: 'title', text: convo.title || 'New chat' });
                metaWrap.createDiv({ cls: 'meta', text: new Date(convo.updatedAt).toLocaleString() });
                const del = item.createEl('button', { cls: 'ai-rag-convo-delete' });
                obsidian.setIcon(del, 'trash-2');
                del.onclick = async (ev) => {
                    ev.stopPropagation();
                    await this.deleteConvo(convo.id);
                    await renderSidebar();
                    await renderTurns();
                };
                item.onclick = async () => {
                    if (convo.id === this.currentConvoId)
                        return;
                    await this.setActiveConvo(convo.id);
                    updateTitleInput();
                    await renderSidebar();
                    await renderTurns();
                };
            }
        };
        const renderTurns = async () => {
            history.empty();
            const formatTime = (turn) => {
                const ts = turn.createdAt;
                if (!ts)
                    return '';
                try {
                    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                }
                catch {
                    return '';
                }
            };
            for (const t of this.convo.turns) {
                const row = history.createDiv({ cls: `ai-rag-turn ${t.role}` });
                const inner = row.createDiv({ cls: 'ai-rag-turn-inner' });
                const avatar = inner.createDiv({ cls: 'ai-rag-turn-avatar', attr: { 'data-role': t.role } });
                avatar.setText(t.role === 'assistant' ? 'AI' : 'You');
                const body = inner.createDiv({ cls: 'ai-rag-turn-body' });
                const meta = body.createDiv({ cls: 'ai-rag-turn-meta' });
                meta.createSpan({ cls: 'role', text: t.role === 'assistant' ? 'Assistant' : 'You' });
                const time = formatTime(t);
                if (time)
                    meta.createSpan({ text: time });
                const bubble = body.createDiv({ cls: 'bubble' });
                if (t.role === 'assistant') {
                    await obsidian.MarkdownRenderer.render(this.app, t.content, bubble, '/', this);
                    if (t.citations?.length) {
                        const cites = bubble.createDiv({ cls: 'citations' });
                        cites.createEl('div', { text: 'Sources:' });
                        for (const link of t.citations) {
                            const a = cites.createEl('a', { cls: 'internal-link', text: link });
                            a.setAttr('data-href', link.replace(/^\[\[|\]\]$/g, ''));
                            a.onclick = (ev) => {
                                ev.preventDefault();
                                const target = a.getAttr('data-href');
                                const [path, hash] = target.split('#');
                                this.app.workspace.openLinkText(path, '/', false, { eState: { line: 0, subpath: hash, scroll: true } });
                            };
                        }
                    }
                    const actions = body.createDiv({ cls: 'ai-rag-turn-actions' });
                    const copyBtn = actions.createEl('button', { attr: { 'aria-label': 'Copy response' } });
                    obsidian.setIcon(copyBtn, 'copy');
                    copyBtn.onclick = async () => {
                        if (navigator?.clipboard?.writeText) {
                            try {
                                await navigator.clipboard.writeText(t.content);
                                new obsidian.Notice('Response copied to clipboard');
                            }
                            catch {
                                new obsidian.Notice('Copy failed.');
                            }
                        }
                        else {
                            new obsidian.Notice('Clipboard unavailable');
                        }
                    };
                }
                else {
                    bubble.setText(t.content);
                }
            }
            if (this.isAnswering) {
                const row = history.createDiv({ cls: 'ai-rag-turn assistant typing' });
                const inner = row.createDiv({ cls: 'ai-rag-turn-inner' });
                const avatar = inner.createDiv({ cls: 'ai-rag-turn-avatar', attr: { 'data-role': 'assistant' } });
                avatar.setText('AI');
                const body = inner.createDiv({ cls: 'ai-rag-turn-body' });
                const meta = body.createDiv({ cls: 'ai-rag-turn-meta' });
                meta.createSpan({ cls: 'role', text: 'Assistant' });
                const bubble = body.createDiv({ cls: 'bubble' });
                bubble.createSpan({ cls: 'ai-rag-typing-dot' });
                bubble.createSpan({ cls: 'ai-rag-typing-dot' });
                bubble.createSpan({ cls: 'ai-rag-typing-dot' });
            }
            history.scrollTo(0, history.scrollHeight);
        };
        const startNewChat = async () => {
            const convo = this.createConvo();
            this.convos[convo.id] = convo;
            await this.setActiveConvo(convo.id);
            updateTitleInput();
            await renderSidebar();
            await renderTurns();
            if (this.sidebarCollapsed) {
                ta.focus();
            }
        };
        toggleBtn.onclick = async () => {
            this.sidebarCollapsed = !this.sidebarCollapsed;
            applySidebarState();
            await this.saveState();
        };
        newBtn.onclick = startNewChat;
        newBtnMain.onclick = startNewChat;
        attachBtn.onclick = () => new obsidian.Notice('Attachment support coming soon.');
        const ask = async (q) => {
            if (!q.trim())
                return;
            ta.setAttr('disabled', 'true');
            send.setAttr('disabled', 'true');
            this.convo.turns.push({ role: 'user', content: q, createdAt: Date.now() });
            const userCount = this.convo.turns.filter(t => t.role === 'user').length;
            if (userCount === 1 || !this.convo.title || this.convo.title === 'New chat') {
                this.convo.title = this.deriveTitle(q);
                updateTitleInput();
            }
            await this.persist();
            await renderTurns();
            await renderSidebar();
            try {
                this.isAnswering = true;
                await renderTurns();
                await renderSidebar();
                const now = Date.now();
                if (now - this.lastIndexRefresh > this.indexRefreshCooldownMs) {
                    await this.indexer.incremental();
                    this.lastIndexRefresh = Date.now();
                }
                await this.retriever.reload();
                const refreshedStats = this.retriever.getStats();
                this.updateStatsDisplay(refreshedStats);
                if (refreshedStats.updatedAt)
                    this.lastIndexRefresh = refreshedStats.updatedAt;
                const root = (this.settings.geminiBaseUrl?.replace(/\/$/, '')) || 'https://generativelanguage.googleapis.com';
                const embUrl = `${root}/v1beta/models/${encodeURIComponent(this.settings.embeddingsModel)}:embedContent?key=${encodeURIComponent(this.settings.geminiApiKey)}`;
                const embRes = await fetch(embUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content: { parts: [{ text: q }] } })
                });
                if (!embRes.ok)
                    throw new Error(`Embedding error: ${embRes.status} ${embRes.statusText}`);
                const emb = await embRes.json();
                const qv = emb?.embedding?.values || [];
                const topk = await this.retriever.topK(qv, this.settings.ragTopK);
                if (!topk.length)
                    throw new Error('No relevant chunks found. Try Reindex.');
                let ctx = '';
                const links = [];
                for (const c of topk) {
                    const tag = `[[${c.path}${c.heading ? `#${c.heading}` : ''}]]`;
                    const chunk = `${tag}\n${c.text.trim()}`;
                    if (ctx.length + chunk.length > (this.settings.ragMaxContextChars))
                        break;
                    ctx += (ctx ? '\n\n---\n\n' : '') + chunk;
                    links.push(tag);
                }
                const recent = this.convo.turns.slice(-Math.max(2, Math.min(this.settings.ragHistoryLimit, this.convo.turns.length)));
                const historyText = recent.map(t => `${t.role.toUpperCase()}: ${t.content}`).join('\n\n');
                const sys = (this.settings.systemPrompt || '').trim();
                const prompt = [
                    sys ? `SYSTEM:\n${sys}` : '',
                    `You are a helpful assistant. Answer using ONLY the CONTEXT below. If unsure, say so briefly.`,
                    `Return strict JSON: {"content":"<markdown>","metadata":{"links":["[[path#heading]]", ...]}}`,
                    `QUESTION:\n${q}`,
                    historyText ? `HISTORY:\n${historyText}` : '',
                    `CONTEXT:\n${ctx}`
                ].filter(Boolean).join('\n\n');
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
                const text = ((data?.candidates?.[0]?.content?.parts) || []).map((p) => p?.text || '').join('\n');
                let parsed = {};
                try {
                    parsed = JSON.parse(text);
                }
                catch {
                    const m = text.match(/\{[\s\S]*\}/);
                    if (m)
                        parsed = JSON.parse(m[0]);
                }
                const answer = parsed?.content || 'Sorry, I could not parse the model output.';
                const cites = (parsed?.metadata?.links || links).filter(Boolean);
                this.convo.turns.push({ role: 'assistant', content: answer, citations: cites, createdAt: Date.now() });
                await this.persist();
                this.isAnswering = false;
                await renderTurns();
                await renderSidebar();
            }
            catch (e) {
                new obsidian.Notice(e.message || String(e));
            }
            finally {
                this.isAnswering = false;
                await renderTurns();
                ta.removeAttribute('disabled');
                send.removeAttribute('disabled');
                ta.value = '';
                ta.focus();
            }
        };
        send.onclick = () => ask(ta.value);
        ta.onkeydown = (e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey))
                ask(ta.value);
        };
        await renderSidebar();
        await renderTurns();
        const commitTitle = async () => {
            const trimmed = titleInput.value.trim();
            this.convo.title = trimmed || 'New chat';
            await this.persist();
            updateTitleInput();
            await renderSidebar();
        };
        titleInput.onblur = () => { commitTitle(); };
        titleInput.onkeydown = (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                titleInput.blur();
            }
        };
    }
    async onClose() {
        this.contentEl.empty();
        this.styleEl?.remove();
        this.styleEl = undefined;
    }
    // ----------------- persistence -----------------
    async loadConvos() {
        const plugin = this.app.plugins.getPlugin('obsidian-ai-bridge');
        const data = (await plugin?.loadData()) || {};
        this.convos = data.convos || {};
        this.sidebarCollapsed = Boolean(data.sidebarCollapsed);
        for (const convo of Object.values(this.convos)) {
            const fallback = convo.updatedAt || convo.createdAt || Date.now();
            convo.turns = convo.turns.map(t => ({ ...t, createdAt: t.createdAt ?? fallback }));
        }
        if (!Object.keys(this.convos).length) {
            const convo = this.createConvo();
            this.convos[convo.id] = convo;
            this.currentConvoId = convo.id;
            this.convo = convo;
            await this.saveState();
            return;
        }
        const candidateId = data.currentConvoId && this.convos[data.currentConvoId]
            ? data.currentConvoId
            : Object.values(this.convos).sort((a, b) => b.updatedAt - a.updatedAt)[0].id;
        this.currentConvoId = candidateId;
        this.convo = this.convos[candidateId];
    }
    createConvo(title = 'New chat') {
        const now = Date.now();
        return {
            id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
            title,
            turns: [],
            createdAt: now,
            updatedAt: now
        };
    }
    deriveTitle(text) {
        const trimmed = text.trim().replace(/\s+/g, ' ');
        if (!trimmed.length)
            return 'New chat';
        return trimmed.length > 48 ? `${trimmed.slice(0, 48)}…` : trimmed;
    }
    async setActiveConvo(id) {
        if (!this.convos[id])
            return;
        this.currentConvoId = id;
        this.convo = this.convos[id];
        await this.saveState();
    }
    async deleteConvo(id) {
        if (!this.convos[id])
            return;
        delete this.convos[id];
        if (!Object.keys(this.convos).length) {
            const convo = this.createConvo();
            this.convos[convo.id] = convo;
        }
        if (!this.currentConvoId || this.currentConvoId === id || !this.convos[this.currentConvoId]) {
            const next = Object.values(this.convos).sort((a, b) => b.updatedAt - a.updatedAt)[0];
            this.currentConvoId = next.id;
            this.convo = this.convos[next.id];
        }
        await this.saveState();
    }
    async saveState() {
        const plugin = this.app.plugins.getPlugin('obsidian-ai-bridge');
        await plugin?.saveData({ currentConvoId: this.currentConvoId, convos: this.convos, sidebarCollapsed: this.sidebarCollapsed });
    }
    async persist() {
        this.convo.updatedAt = Date.now();
        this.convos[this.convo.id] = this.convo;
        await this.saveState();
    }
}

class AIBridgePlugin extends obsidian.Plugin {
    constructor() {
        super(...arguments);
        this.statusBarItemEl = null;
    }
    // ---------- Project helpers ----------
    root() {
        // requires `projectsRoot` in BridgeSettings/DEFAULT_SETTINGS
        return this.settings.projectsRoot || 'projects';
    }
    async projectFolderExists(name) {
        const p = `${this.root()}/${name}`;
        return await this.app.vault.adapter.exists(p);
    }
    extractFirstWikiLink(text) {
        const m = text.match(/\[\[([^\]]+)\]\]/);
        return m ? m[1].trim() : null;
    }
    /**
     * project resolution priority:
     * 1) frontmatter.project
     * 2) metadata.project
     * 3) metadata.links that already exist as projects/<name>
     * 4) first [[...]] in AI content that exists as a project folder
     * 5) 'Misc'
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
    // ---------- Link normalization ----------
    asProjectIndexLink(name) {
        return `[[${this.root()}/${name}/index|${name}]]`;
    }
    /** Rewrite inline [[Some Project]] to [[projects/Some Project/index|Some Project]] if the project exists */
    async normalizeWikiLinksToProjectIndex(text) {
        const re = /\[\[([^\]\|#]+)(?:#[^\|\]]*)?(?:\|[^\]]*)?\]\]/g;
        const edits = [];
        let m;
        while ((m = re.exec(text))) {
            const raw = m[0];
            const target = m[1].trim();
            if (!target)
                continue;
            if (await this.projectFolderExists(target)) {
                edits.push({ start: m.index, end: m.index + raw.length, replacement: this.asProjectIndexLink(target) });
            }
        }
        if (!edits.length)
            return text;
        edits.sort((a, b) => b.start - a.start);
        let out = text;
        for (const e of edits)
            out = out.slice(0, e.start) + e.replacement + out.slice(e.end);
        return out;
    }
    /** Normalize frontmatter `links:` array similarly */
    async normalizeFrontmatterLinks(links) {
        if (!Array.isArray(links) || !links.length)
            return [];
        const out = [];
        for (const l of links) {
            const name = (l.match(/\[\[([^\]\|#]+)\]/)?.[1] ?? l).trim();
            if (await this.projectFolderExists(name))
                out.push(this.asProjectIndexLink(name));
            else
                out.push(l);
        }
        return Array.from(new Set(out));
    }
    // ---------- Obsidian lifecycle ----------
    async onload() {
        await this.loadSettings();
        // Settings tab
        this.addSettingTab(new BridgeSettingTab(this.app, this));
        // Status bar
        this.statusBarItemEl = this.addStatusBarItem();
        this.statusBarItemEl.setText('');
        // Normal commands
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
        // --------- RAG Chat view ----------
        this.registerView(VIEW_TYPE_RAG_CHAT, (leaf) => new RagChatView(leaf, this.settings));
        this.addCommand({
            id: 'ai-bridge-open-rag-chat',
            name: 'Open RAG Chat',
            callback: async () => {
                const leaf = this.app.workspace.getLeaf(true); // never null
                await leaf.setViewState({ type: VIEW_TYPE_RAG_CHAT, active: true });
                this.app.workspace.revealLeaf(leaf);
            }
        });
    }
    onunload() {
        // Close any open RAG panes
        for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_RAG_CHAT)) {
            leaf.detach();
        }
    }
    async loadSettings() {
        this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    }
    async saveSettings() {
        await this.saveData(this.settings);
    }
    // ---------- Provider plumbing ----------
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
    // ---------- File organization ----------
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
        // normalize links
        const normalizedBody = await this.normalizeWikiLinksToProjectIndex(res.content);
        const modelLinks = Array.isArray(res.metadata?.links) ? res.metadata.links : [];
        const normalizedLinks = await this.normalizeFrontmatterLinks(modelLinks);
        const merged = enforceMetadata({ ...fm, title, subtitle: 'Meeting Notes', project: projectName, links: normalizedLinks }, { ...res.metadata, links: normalizedLinks }, this.settings.requiredMetadataKeys);
        const finalDoc = joinFrontmatter(merged, normalizedBody);
        await this.app.vault.modify(targetFile, finalDoc);
    }
    // ---------- Commands ----------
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
            if (selection)
                ed.replaceSelection(res.content);
            else
                ed.setValue(res.content);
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
