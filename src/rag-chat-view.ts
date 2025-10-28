import { App, ItemView, MarkdownRenderer, Notice, setIcon, TFile } from 'obsidian';
import type { WorkspaceLeaf } from 'obsidian';
import { BridgeSettings } from './settings';
import { reindexVault } from './rag-core';

export const VIEW_TYPE_RAG_CHAT = 'ai-bridge-rag-chat';

type Turn = { role: 'user' | 'assistant'; content: string; citations?: string[] };
type Conversation = { id: string; title: string; turns: Turn[]; createdAt: number; updatedAt: number };

type RagChunk = {
  id: string;
  path: string;
  heading?: string;
  start: number;
  end: number;
  text: string;
  vector: number[];
};

type RagIndex = {
  version: 1;
  model: string;
  updatedAt: number;
  chunks: RagChunk[];
};

const DEFAULT_INDEX_PATH = '.obsidian/plugins/obsidian-ai-bridge/index.json';

function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

async function readJson(app: App, path: string): Promise<any | null> {
  const f = app.vault.getAbstractFileByPath(path) as TFile | null;
  if (!f) return null;
  try { return JSON.parse(await app.vault.read(f)); } catch { return null; }
}

async function writeJson(app: App, path: string, obj: any): Promise<void> {
  const f = app.vault.getAbstractFileByPath(path) as TFile | null;
  const payload = JSON.stringify(obj);
  if (f) await app.vault.modify(f, payload);
  else await app.vault.create(path, payload);
}

export class RagChatView extends ItemView {
  private container!: HTMLElement;
  private convo!: Conversation;
  constructor(leaf: WorkspaceLeaf, private settings: BridgeSettings) { super(leaf); }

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
      new Notice('RAG: indexing…', 0);
      try {
        await reindexVault(this.app, {
          geminiApiKey: this.settings.geminiApiKey,
          geminiBaseUrl: this.settings.geminiBaseUrl,
          ragIncludeRoots: this.settings.ragIncludeRoots || [],
          ragMinChars: this.settings.ragMinChars ?? 200,
          ragTargetChars: this.settings.ragTargetChars ?? 800,
          ragMaxChars: this.settings.ragMaxChars ?? 1200,
        }, this.settings.ragIndexPath || DEFAULT_INDEX_PATH);
        new Notice('RAG: index complete');
      } catch (e: any) {
        console.error(e);
        new Notice(`Index error: ${e.message || e}`);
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
    const send = input.createEl('button'); setIcon(send, 'send');

    const renderTurns = async () => {
      history.empty();
      for (const t of this.convo.turns) {
        const row = history.createDiv({ cls: `turn ${t.role}` });
        if (t.role === 'assistant') {
          await MarkdownRenderer.render(this.app, t.content, row, '/', this);
          if (t.citations?.length) {
            const cites = row.createDiv({ cls: 'citations' });
            cites.createEl('div', { text: 'Sources:' });
            for (const link of t.citations) {
              const a = cites.createEl('a', { cls: 'internal-link', text: link });
              a.setAttr('data-href', link.replace(/^\[\[|\]\]$/g, ''));
              a.onclick = (ev) => {
                ev.preventDefault();
                const target = a.getAttr('data-href')!;
                const [path, hash] = target.split('#');
                this.app.workspace.openLinkText(path, '/', false, { eState: { scroll: true, subpath: hash } });
              };
            }
          }
        } else row.createEl('pre', { text: t.content });
      }
      history.scrollTo(0, history.scrollHeight);
    };

    const ask = async (q: string) => {
      if (!q.trim()) return;
      ta.setAttr('disabled', 'true'); send.setAttr('disabled', 'true');

      this.convo.turns.push({ role: 'user', content: q });
      await this.persist(); await renderTurns();

      try {
        // 1) load index
        const indexPath = this.settings.ragIndexPath || DEFAULT_INDEX_PATH;
        const idx = await readJson(this.app, indexPath) as RagIndex | null;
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
        if (!embRes.ok) throw new Error(`Embedding error: ${embRes.status} ${embRes.statusText}`);
        const embJson = await embRes.json();
        const qv: number[] = embJson?.embedding?.values || [];
        if (!qv.length) throw new Error('Empty query embedding.');

        // 3) retrieve topK
        const topK = Math.max(1, this.settings.ragTopK ?? 6);
        const scored = idx.chunks
          .map(c => ({ c, s: cosine(c.vector || [], qv) }))
          .sort((a, b) => b.s - a.s)
          .slice(0, topK);

        // 4) build context with budget
        const ctxBudget = this.settings.ragMaxContextChars ?? 6000;
        let ctx = '';
        const citations: string[] = [];
        for (const { c } of scored) {
          const wl = `[[${c.path}${c.heading ? `#${c.heading}` : ''}]]`;
          const piece = `${wl}\n${c.text.trim()}`;
          if ((ctx + '\n\n---\n\n' + piece).length > ctxBudget) break;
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
            contents: [{ role: 'user', parts: [{ text: prompt }]}],
            generationConfig: { temperature: 0.1, response_mime_type: 'application/json' }
          })
        });
        if (!res.ok) throw new Error(`Gemini error: ${res.status} ${res.statusText}`);
        const data = await res.json();
        const text = (data?.candidates?.[0]?.content?.parts || []).map((p: any) => p?.text || '').join('\n');

        // 7) robust parse
        let parsed: { content?: string; metadata?: { links?: string[] } } = {};
        try { parsed = JSON.parse(text); }
        catch {
          const m = text.match(/\{[\s\S]*\}/); if (m) parsed = JSON.parse(m[0]);
          else parsed = { content: 'Sorry, could not parse model output.' };
        }

        const answer = parsed?.content || 'No answer.';
        // Prefer model-provided links; otherwise fall back to retrieved citations
        const cites = (parsed?.metadata?.links && parsed.metadata.links.length) ? parsed.metadata.links : citations;

        this.convo.turns.push({ role: 'assistant', content: answer, citations: cites });
        await this.persist();
        await renderTurns();
      } catch (e: any) {
        console.error(e);
        new Notice(e.message || String(e));
      } finally {
        ta.removeAttribute('disabled'); send.removeAttribute('disabled'); ta.value = ''; ta.focus();
      }
    };

    send.onclick = () => ask(ta.value);
    ta.onkeydown = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) ask(ta.value); };

    await renderTurns();
  }

  async onClose() { this.contentEl.empty(); }

  // ---- persistence (plugin data)
  private async loadOrCreateConvo(): Promise<Conversation> {
    const plugin = (this.app as any).plugins.getPlugin('obsidian-ai-bridge');
    const all = (await plugin?.loadData()) || {};
    if (all.currentConvoId && all.convos?.[all.currentConvoId]) return all.convos[all.currentConvoId];
    const id = String(Date.now());
    const convo: Conversation = { id, title: 'New chat', turns: [], createdAt: Date.now(), updatedAt: Date.now() };
    await plugin?.saveData({ currentConvoId: id, convos: { [id]: convo } });
    return convo;
  }

  private async persist() {
    const plugin = (this.app as any).plugins.getPlugin('obsidian-ai-bridge');
    this.convo.updatedAt = Date.now();
    const all = (await plugin?.loadData()) || {};
    all.currentConvoId = this.convo.id;
    all.convos = all.convos || {};
    all.convos[this.convo.id] = this.convo;
    await plugin?.saveData(all);
  }
}
