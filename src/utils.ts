import { parseYaml, stringifyYaml, TFile, App, Notice } from 'obsidian';

export function fillTemplate(tpl: string, content: string): string {
  return tpl.replace(/\{\{\s*content\s*\}\}/gi, content);
}

export function splitFrontmatter(text: string): { fm: any; body: string } {
  if (text.startsWith('---')) {
    const end = text.indexOf('\n---', 3);
    if (end !== -1) {
      const fmRaw = text.substring(3, end).trim();
      const body = text.substring(end + 4).replace(/^\n/, '');
      try {
        const fm = parseYaml(fmRaw) || {};
        return { fm, body };
      } catch (e) {
        new Notice('Warning: frontmatter parse failed, proceeding without changes.');
        return { fm: {}, body: text };
      }
    }
  }
  return { fm: {}, body: text };
}

export function joinFrontmatter(fm: any, body: string): string {
  const fmStr = stringifyYaml(fm).trim();
  return fmStr && fmStr !== '{}' ? `---\n${fmStr}\n---\n\n${body}` : body;
}

export function enforceMetadata(fm: any, metadata: any, requiredKeys: string[]): any {
  const out = { ...(fm || {}) };
  const incoming = metadata || {};

  // accept only non-empty values from model
  for (const k of Object.keys(incoming)) {
    const v = incoming[k];
    if (v === undefined || v === null) continue;
    if (typeof v === 'string' && v.trim() === '') continue;
    if (Array.isArray(v) && v.length === 0) continue;
    out[k] = v;
  }

  // ensure required keys exist so Properties render
  for (const k of requiredKeys) {
    if (out[k] === undefined) {
      if (k === 'tags' || k === 'links') out[k] = [];
      else out[k] = '';
    }
  }

  // normalize arrays (unique, sorted optional)
  if (Array.isArray(out.tags))  out.tags  = Array.from(new Set(out.tags)).filter(Boolean);
  if (Array.isArray(out.links)) out.links = Array.from(new Set(out.links)).filter(Boolean);

  return out;
}

export async function readActiveFile(app: App): Promise<{ file: TFile; text: string } | null> {
  const file = app.workspace.getActiveFile();
  if (!file) return null;
  const text = await app.vault.read(file);
  return { file, text };
}

export function coerceJson<T = any>(raw: string): T {
  let txt = (raw || '').trim();

  // Strip ```json ... ``` fences if present
  const fence = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) txt = fence[1].trim();

  // If still has extra prose, try to grab the last JSON object
  if (!txt.startsWith('{') || !txt.endsWith('}')) {
    const m = txt.match(/\{[\s\S]*\}/);
    if (m) txt = m[0];
  }

  // Sanitize common issues
  // – replace smart quotes
  txt = txt.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  // – remove trailing commas before } or ]
  txt = txt.replace(/,\s*([}\]])/g, '$1');

  try {
    return JSON.parse(txt);
  } catch (e) {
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
