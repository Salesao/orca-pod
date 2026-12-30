/** Source offsets are UTF-16 (String.slice); lines are one-based and inclusive. */
export const splitVersion = 4;
const maxChars = 920;
export const normalize = text => String(text ?? '').normalize('NFKC').toLowerCase();
const symbols = /[\p{L}\p{M}\p{N}_]+(?:[./:#-][\p{L}\p{M}\p{N}_]+)*/gu;
export function tokens(text, parts = true) {
  const out = [];
  for (const [word] of String(text ?? '').normalize('NFKC').matchAll(symbols)) {
    const whole = word.toLowerCase();
    out.push(whole);
    if (!parts) continue;
    const split = word.replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
      .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
      .replace(/(\p{L})(\p{N})|(\p{N})(\p{L})/gu, '$1$3 $2$4')
      .toLowerCase().split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean);
    if (split.length > 1) out.push(...split);
    // Keep dotted member names and file basenames in a longer path.
    for (const part of whole.split(/[/:#]/)) {
      if (part && part !== whole && !split.includes(part)) out.push(part);
    }
  }
  return out;
}

function frequencies(text) {
  const counts = new Map();
  for (const term of tokens(text)) counts.set(term, (counts.get(term) ?? 0) + 1);
  return [...counts];
}

// Locate JSON values in the original bytes instead of pretty-printing a new record.
function recordSpans(text) {
  const lex = /"(?:\\.|[^"\\])*"|[{}[\],:]|[^\s{}[\],:]+/gy;
  let pos = 0;
  const spans = [];
  function next() {
    while (/\s/.test(text[pos] ?? '')) pos++;
    lex.lastIndex = pos;
    const token = lex.exec(text);
    if (!token) throw new Error('Invalid memory record');
    pos = lex.lastIndex;
    return token[0];
  }
  function visit(field, depth) {
    if (depth > 64) throw new Error('Record nested too deeply');
    const value = next();
    if (value !== '{' && value !== '[') {
      if (field && value.startsWith('"')) spans.push({from: pos - value.length, to: pos, field});
      return;
    }
    const end = value === '{' ? '}' : ']';
    let index = 0;
    while (true) {
      const first = next();
      if (first === end) break;
      if (value === '{') {
        const name = JSON.parse(first);
        next();
        visit(field ? field + '.' + name : name, depth + 1);
      } else {
        pos -= first.length;
        visit(field + '[' + index++ + ']', depth + 1);
      }
      if (next() === end) break;
    }
  }
  visit('', 0);
  return spans;
}

// Tags contribute shared frequencies, without adding one embedding per tag.
// Resolve the original source range only for a returned tag match.
export function recordTagSpan(source,terms,phrase) {
  const matches = t => /\s/u.test(phrase) ? normalize(t).includes(phrase) : tokens(t,false).includes(phrase);
  let i = source.tags.findIndex(matches);
  if (i<0) i=source.tags.findIndex(t=>tokens(t).some(term=>terms.has(term)));
  if (i<0) return null;
  const span = recordSpans(source.text).find(x=>x.field==='tags['+i+']');
  if (!span) return null;
  const line = source.text.slice(0,span.from).split('\n').length;
  return {...span,start:line,end:line,section:[]};
}

function markdownSpans(lines) {
  const blocks = [];
  const headings = [];
  let fence, current;
  function flush() {
    if (current) blocks.push(current);
    current = null;
  }
  for (const {line, from} of lines) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      current.to = from + line.length;
      if (marker?.[0] === fence[0] && marker.length >= fence.length && !line.trim().slice(marker.length)) {
        fence = null;
        flush();
      }
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    const h = /^ {0,3}(#{1,6})[ \t]+(.+)/.exec(line);
    if (h) {
      flush();
      headings.length = h[1].length - 1;
      headings.push(h[2].trim());
    }
    const kind = marker ? 'code' : h ? 'heading' : /^\s*(?:[-*+] |\d+[.)] )/.test(line) ? 'list'
      : /\|.*\|/.test(line) ? 'table' : 'paragraph';
    if (kind !== current?.kind || marker) flush();
    if (marker) fence = marker;
    if (!current) current = {kind, from, section: headings.filter(Boolean)};
    current.to = from + line.length;
  }
  flush();

  // Pack adjacent complete blocks. Never merge across a new heading with preceding prose.
  const groups = [];
  for (const b of blocks) {
    const last = groups.at(-1);
    if (last && b.to - last.from <= maxChars && (b.kind !== 'heading' || last.kind === 'heading')) {
      last.to = b.to;
      last.kind = b.kind;
      last.section = b.section;
    } else groups.push({...b});
  }
  return groups;
}

// Source-level frequencies are shared across chunks, including record fields.
// Section titles override only the title column. Preserve the BM25 field order.
export function sourceFields(source) {
  return [source.title,source.tags.join(' '),source.summary].map(frequencies);
}

export function chunkFields(source,chunk) {
  const fields=source.searchFields;
  return [fields[chunk.heading ?? 0],fields[1],fields[2],chunk.terms];
}

export function chunkSource(source, whole = false, fields = sourceFields(source)) {
  const {text} = source;
  const headings = new Map();
  const lines = [...text.matchAll(/[^\n]*(?:\n|$)/g)].map(m => ({
    from: m.index, line: m[0].replace(/\r?\n$/, '')
  }));
  let line = 0;
  function number(at) {
    while (line + 1 < lines.length && lines[line + 1].from <= at) line++;
    return line + 1;
  }
  const spans = whole ? [] : source.kind === 'record' ? recordSpans(text)
    .filter(s => /^(?:taskId|summary|title|pipeline\.report|items\[\d+\]\.(?:text|sources\[\d+\]\.(?:note|path|reference)))$/.test(s.field))
    : markdownSpans(lines);
  if (!spans.length) spans.push({from:0, to:text.length});
  const chunks = [];
  for (const {from, to, section = [], field} of spans) {
    let a = from;
    do {
      // Split oversized lines too. Bound punctuation-heavy input for small tokenizers.
      let b = whole ? to : Math.min(a + maxChars, to);
      if (!whole) {
        const sample = text.slice(a,b);
        if (sample.split(/\s/u).length > 310 || (sample.match(/[\p{N}\p{P}\p{S}]|\p{Script=Han}|\p{L}+/gu)?.length ?? 0) > 310 ||
            /[^\s]{75}/u.test(sample)) b = Math.min(b, a + 340);
        if (b < to) {
          const nl = text.lastIndexOf('\n', b-1);
          const cut = nl > a + (b-a)*0.45 ? nl : text.lastIndexOf(' ', b-1);
          if (cut > a + (b-a)*0.45) b = cut + 1;
          if (/[\uD800-\uDBFF]/.test(text[b-1])) b--;
        }
      }
      const quote = text.slice(a,b);
      const start = number(a), end = number(Math.max(a, b - 1));
      const body = field && a === from && b === to ? JSON.parse(quote) : quote;
      const title = [source.title, ...section.filter(x=>x!==source.title)].join(' ');
      if (title!==source.title && !headings.has(title)) {
        headings.set(title,fields.length);
        fields.push(frequencies(title));
      }
      chunks.push({from:a,to:b,start,end,section,field,heading:headings.get(title),terms:frequencies(body)});
      a = b;
    } while (a < to);
  }
  return chunks;
}

export function modelInput(source, chunk) {
  const body = source.text.slice(chunk.from, chunk.to);
  const title = chunk.section.length ? chunk.section.join(' / ') : source.title;
  const prefix = title && !body.includes(title) ? title.slice(0,100) + '\n' : '';
  return prefix + body;
}
