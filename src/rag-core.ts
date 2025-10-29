import { App, TFile, normalizePath } from 'obsidian';

type Chunk = {
  id: string;           // path#start
  path: string;         // vault-relative path
  heading?: string;     // optional subpath
  start: number;
  end: number;
  text: string;
  vector: number[];
};

type IndexJson = {
  version: number;
  model: string;
  updatedAt: number;
  chunks: Chunk[];
  stats?: IndexStats;
};

type IndexStats = {
  totalFiles: number;
  indexedFiles: number;
  skippedFiles: number;
  skippedPaths: string[];
  chunkCount: number;
};

type BuildOpts = {
  include: string[];
  exclude: string[];
  chunk: number;
  overlap: number;
  embModel: string;
  apiKey: string;
  baseUrl?: string;
  indexPath: string;    // .obsidian/plugins/obsidian-ai-bridge/index.json
};

const VERSION = 1;

function globToRegex(glob: string): RegExp {
  const cleaned = glob.replace(/\\/g, '/');
  const escaped = cleaned.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const pattern = escaped
    .replace(/\*\*/g, '::DOUBLE_STAR::')
    .replace(/\*/g, '[^/]*')
    .replace(/::DOUBLE_STAR::/g, '.*')
    .replace(/\?/g, '[^/]');
  return new RegExp(`^${pattern}$`, 'i');
}

export class Indexer {
  private includeMatchers: RegExp[];
  private excludeMatchers: RegExp[];

  constructor(private app: App, private opts: BuildOpts) {
    this.includeMatchers = (opts.include?.length ? opts.include : ['**/*']).map(globToRegex);
    this.excludeMatchers = (opts.exclude || []).map(globToRegex);
  }

  private async embed(text: string): Promise<number[]> {
    const root = (this.opts.baseUrl?.replace(/\/$/, '')) || 'https://generativelanguage.googleapis.com';
    const url = `${root}/v1beta/models/${encodeURIComponent(this.opts.embModel)}:embedContent?key=${encodeURIComponent(this.opts.apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: { parts: [{ text }] } })
    });
    if (!res.ok) throw new Error(`Embedding error: ${res.status} ${res.statusText}`);
    const json = await res.json();
    return json?.embedding?.values || [];
  }

  private shouldInclude(path: string) {
    const p = normalizePath(path);
    const inc = this.includeMatchers.some(re => re.test(p));
    const exc = this.excludeMatchers.some(re => re.test(p));
    return inc && !exc;
  }

  private async chunkFile(file: TFile): Promise<Chunk[]> {
    const text = await this.app.vault.read(file);
    const size = this.opts.chunk;
    const overlap = this.opts.overlap;
    const chunks: Chunk[] = [];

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
      if (end === text.length) break;
    }
    return chunks;
  }

  private async enumerateFiles(): Promise<TFile[]> {
    const files = this.app.vault.getMarkdownFiles();
    return files.filter(f => this.shouldInclude(f.path));
  }

  private async writeIndex(index: IndexJson) {
    const path = normalizePath(this.opts.indexPath);
    const tmp = normalizePath(this.opts.indexPath + '.tmp');

    const adapter = this.app.vault.adapter;
    await adapter.write(tmp, JSON.stringify(index));
    if (await adapter.exists(path)) await adapter.remove(path);
    await adapter.rename(tmp, path);                     // 👈 atomic-ish write
  }

  async rebuild(): Promise<void> {
    const files = await this.enumerateFiles();
    const chunks: Chunk[] = [];
    const indexedPaths = new Set<string>();
    const skippedPaths: string[] = [];
    for (const f of files) {
      const c = await this.chunkFile(f);
      chunks.push(...c);
      if (c.length > 0) indexedPaths.add(f.path);
      else skippedPaths.push(f.path);
    }
    const index: IndexJson = {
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
  async incremental(): Promise<void> {
    await this.rebuild();
  }
}

export class Retriever {
  private idx: IndexJson = { version: VERSION, model: '', updatedAt: 0, chunks: [] };

  constructor(private app: App, private indexPath: string) {}

  async reload() {
    const path = normalizePath(this.indexPath);
    const adapter = this.app.vault.adapter;
    if (!(await adapter.exists(path))) {
      this.idx = { version: VERSION, model: '', updatedAt: 0, chunks: [] };
      return;
    }
    try {
      const raw = await adapter.read(path);
      this.idx = JSON.parse(raw) as IndexJson;
    } catch {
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
  private static cos(a: number[], b: number[]) {
    let dot = 0, na = 0, nb = 0;
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
      dot += a[i] * b[i];
      na += a[i] * a[i];
      nb += b[i] * b[i];
    }
    return dot / (Math.sqrt(na) * Math.sqrt(nb) + 1e-8);
  }

  async topK(queryVec: number[], k: number) {
    const scored = this.idx.chunks.map(c => ({ score: Retriever.cos(queryVec, c.vector), ...c }));
    scored.sort((x, y) => y.score - x.score);
    return scored.slice(0, Math.max(1, k));
  }
}
