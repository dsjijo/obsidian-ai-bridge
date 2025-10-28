import { App, normalizePath, TFile, Notice } from 'obsidian';

type Embedding = number[];

export interface RagIndex {
  version: 1;
  model: string;
  updatedAt: number;
  chunks: Array<{
    id: string;
    path: string;        // vault path
    heading?: string;    // nearest H1/H2 if found
    start: number;       // char offset
    end: number;         // char offset
    text: string;        // raw text
    vector: Embedding;   // embedding
  }>;
}

function withoutFrontmatter(src: string): string {
  if (src.startsWith('---')) {
    const end = src.indexOf('\n---', 3);
    if (end !== -1) return src.slice(end + 4).replace(/^\n/, '');
  }
  return src;
}

function splitByHeadings(text: string): { heading?: string; body: string }[] {
  const lines = text.split(/\r?\n/);
  const out: { heading?: string; body: string }[] = [];
  let curHead: string | undefined;
  let buf: string[] = [];
  const flush = () => {
    if (buf.length) out.push({ heading: curHead, body: buf.join('\n').trim() });
    buf = [];
  };
  for (const ln of lines) {
    const h = ln.match(/^#{1,2}\s+(.*)$/);
    if (h) {
      flush();
      curHead = h[1].trim();
    } else {
      buf.push(ln);
    }
  }
  flush();
  return out.filter(s => s.body.length > 0);
}

function greedyChunk(body: string, minChars: number, targetChars: number, maxChars: number): { start: number; end: number; text: string }[] {
  const parts = body.split(/\n\s*\n/); // paragraphs
  const chunks: { start: number; end: number; text: string }[] = [];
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
    if (!acc) accStart = pos;
    if ((acc + para).length <= maxChars) {
      acc += para;
      if (acc.length >= targetChars) { pushAcc(); }
    } else {
      if (acc.length >= minChars) pushAcc();
      // if para itself too large, hard-split
      if (para.length > maxChars) {
        for (let i = 0; i < para.length; i += maxChars) {
          const slice = para.slice(i, i + maxChars);
          chunks.push({ start: pos + i, end: pos + i + slice.length, text: slice.trim() });
        }
        acc = '';
      } else {
        acc = para;
        accStart = pos;
      }
    }
    pos += para.length;
  }
  if (acc.length) pushAcc();
  return chunks;
}

async function embedGemini(apiKey: string, text: string, baseUrl?: string): Promise<Embedding> {
  const root = (baseUrl?.replace(/\/$/, '') || 'https://generativelanguage.googleapis.com');
  const url = `${root}/v1beta/models/text-embedding-004:embedContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type':'application/json' },
    body: JSON.stringify({ content: { parts: [{ text }] } })
  });
  if (!res.ok) {
    const msg = await res.text().catch(()=> '');
    throw new Error(`Embed failed ${res.status}: ${msg}`);
  }
  const json = await res.json();
  const v = json?.embedding?.values;
  if (!Array.isArray(v)) throw new Error('No embedding.values in response');
  return v.map((x: any) => Number(x));
}

export async function reindexVault(app: App, settings: {
  geminiApiKey: string;
  geminiBaseUrl?: string;
  ragIncludeRoots: string[];
  ragMinChars: number;
  ragTargetChars: number;
  ragMaxChars: number;
}, outPath = '.obsidian/plugins/obsidian-ai-bridge/index.json') {
  if (!settings.geminiApiKey) throw new Error('Gemini API key missing');

  const roots = (settings.ragIncludeRoots || []).map(r => normalizePath(r));
  const mdFiles = app.vault.getMarkdownFiles()
    .filter(f => roots.length === 0 || roots.some(r => f.path.startsWith(r + '/')));

  if (mdFiles.length === 0) {
    new Notice('RAG indexer: no markdown files found in selected roots.');
  }

  const chunks: RagIndex['chunks'] = [];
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
        } catch (e:any) {
          console.error('Embed error', f.path, e);
        }
      }
      offsetBase += s.body.length + 1;
    }
  }

  const index: RagIndex = {
    version: 1,
    model: 'text-embedding-004',
    updatedAt: Date.now(),
    chunks
  };
  const file = app.vault.getAbstractFileByPath(outPath) as TFile | null;
  const payload = JSON.stringify(index);
  if (file) await app.vault.modify(file, payload);
  else await app.vault.create(outPath, payload);

  new Notice(`RAG indexer: indexed ${chunks.length} chunks from ${mdFiles.length} files.`);
}
