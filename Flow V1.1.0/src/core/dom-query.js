/**
 * Lightweight CSS + jQuery-style pseudo-selector engine for Google Flow's Angular Material DOM.
 * Supports:
 * - Standard CSS selectors and comma-separated fallbacks (`a, b`)
 * - Combinators (` `, `>`, `+`, `~`)
 * - `:contains("...")` / `:contains('...')`
 * - `:has(...)` (including nested jQuery extensions like `:has(mat-icon:contains("add"))`)
 * - `:eq(n)` (supports negative indices like `:eq(-1)`), `:first`, `:first()`, `:last`, `:last()`
 * - `:visible`, `:disabled`
 */

function splitTopLevel(input, delimiter) {
  const parts = [];
  let current = '';
  let depthParen = 0;
  let depthBracket = 0;
  let quote = null;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      current += ch;
      if (ch === '\\' && i + 1 < input.length) {
        current += input[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '(') depthParen++;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === '[') depthBracket++;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);

    if (depthParen === 0 && depthBracket === 0) {
      if (delimiter === ' ') {
        if (/\s/.test(ch)) {
          if (current.trim()) {
            parts.push(current.trim());
            current = '';
          }
          continue;
        }
      } else if (ch === delimiter) {
        parts.push(current.trim());
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) {
    parts.push(current.trim());
  }
  return parts;
}

function tokenizeChain(selector) {
  const tokens = [];
  let buf = '';
  let depthParen = 0;
  let depthBracket = 0;
  let quote = null;

  const pushBuf = () => {
    const trimmed = buf.trim();
    if (trimmed) tokens.push({ type: 'compound', value: trimmed });
    buf = '';
  };

  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (quote) {
      buf += ch;
      if (ch === '\\' && i + 1 < selector.length) buf += selector[++i];
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
      continue;
    }
    if (ch === '(') depthParen++;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === '[') depthBracket++;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);

    if (depthParen === 0 && depthBracket === 0) {
      if (ch === '>' || ch === '+' || ch === '~') {
        pushBuf();
        tokens.push({ type: 'combinator', value: ch });
        continue;
      }
      if (/\s/.test(ch)) {
        pushBuf();
        // Look ahead past whitespace for explicit combinator
        let j = i;
        while (j < selector.length && /\s/.test(selector[j])) j++;
        if (j < selector.length && (selector[j] === '>' || selector[j] === '+' || selector[j] === '~')) {
          tokens.push({ type: 'combinator', value: selector[j] });
          i = j;
        } else if (tokens.length > 0 && tokens[tokens.length - 1].type !== 'combinator') {
          tokens.push({ type: 'combinator', value: ' ' });
        }
        continue;
      }
    }
    buf += ch;
  }
  pushBuf();
  if (tokens.length > 0 && tokens[tokens.length - 1].type === 'combinator') {
    tokens.pop();
  }
  return tokens;
}

const CUSTOM_PSEUDOS = new Set(['contains', 'has', 'eq', 'first', 'last', 'visible', 'disabled']);

function parseCompound(compound) {
  let baseCss = '';
  const filters = [];
  let i = 0;
  let quote = null;
  let depthBracket = 0;

  while (i < compound.length) {
    const ch = compound[i];
    if (quote) {
      baseCss += ch;
      if (ch === '\\' && i + 1 < compound.length) baseCss += compound[++i];
      else if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      baseCss += ch;
      i++;
      continue;
    }
    if (ch === '[') {
      depthBracket++;
      baseCss += ch;
      i++;
      continue;
    }
    if (ch === ']') {
      depthBracket = Math.max(0, depthBracket - 1);
      baseCss += ch;
      i++;
      continue;
    }

    if (depthBracket === 0 && ch === ':' && compound[i + 1] !== ':') {
      const rest = compound.slice(i + 1);
      const nameMatch = rest.match(/^([a-zA-Z_-]+)/);
      if (nameMatch && CUSTOM_PSEUDOS.has(nameMatch[1])) {
        const name = nameMatch[1];
        let cursor = i + 1 + name.length;
        let arg = null;
        if (compound[cursor] === '(') {
          let depth = 1;
          let q = null;
          let inner = '';
          cursor++;
          while (cursor < compound.length && depth > 0) {
            const c = compound[cursor];
            if (q) {
              inner += c;
              if (c === '\\' && cursor + 1 < compound.length) inner += compound[++cursor];
              else if (c === q) q = null;
            } else if (c === '"' || c === "'") {
              q = c;
              inner += c;
            } else if (c === '(') {
              depth++;
              inner += c;
            } else if (c === ')') {
              depth--;
              if (depth > 0) inner += c;
            } else {
              inner += c;
            }
            cursor++;
          }
          arg = inner;
        }
        filters.push({ name, arg });
        i = cursor;
        continue;
      }
    }

    baseCss += ch;
    i++;
  }

  return { baseCss: baseCss.trim() || '*', filters };
}

function stripQuotes(str) {
  const s = (str ?? '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

export function isElementVisible(el) {
  if (!el || el.nodeType !== 1) return false;
  if (!el.isConnected) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

export function isElementDisabled(el) {
  if (!el) return true;
  if (el.disabled === true) return true;
  if (el.getAttribute('aria-disabled') === 'true') return true;
  if (el.hasAttribute('disabled')) return true;
  return false;
}

export function isElementReady(el) {
  return Boolean(el && isElementVisible(el) && !isElementDisabled(el));
}

function applyFilters(elements, filters) {
  let list = elements;
  for (const f of filters) {
    if (f.name === 'contains') {
      const needle = stripQuotes(f.arg);
      list = list.filter((el) => (el.textContent || '').includes(needle));
    } else if (f.name === 'has') {
      const sub = f.arg || '';
      list = list.filter((el) => queryAll(sub, el).length > 0);
    } else if (f.name === 'visible') {
      list = list.filter((el) => isElementVisible(el));
    } else if (f.name === 'disabled') {
      list = list.filter((el) => isElementDisabled(el));
    } else if (f.name === 'first') {
      list = list.length > 0 ? [list[0]] : [];
    } else if (f.name === 'last') {
      list = list.length > 0 ? [list[list.length - 1]] : [];
    } else if (f.name === 'eq') {
      const idx = parseInt(stripQuotes(f.arg), 10);
      if (Number.isNaN(idx)) {
        list = [];
      } else {
        const resolved = idx < 0 ? list.length + idx : idx;
        list = resolved >= 0 && resolved < list.length ? [list[resolved]] : [];
      }
    }
  }
  return list;
}

function stepCandidates(roots, combinator, baseCss) {
  const result = [];
  const seen = new Set();
  const add = (el) => {
    if (!seen.has(el)) {
      seen.add(el);
      result.push(el);
    }
  };

  for (const root of roots) {
    if (!combinator || combinator === ' ') {
      try {
        const matches = root.querySelectorAll(baseCss);
        for (const m of matches) add(m);
      } catch {
        // Fallback if baseCss is unusual
      }
    } else if (combinator === '>') {
      for (const child of root.children) {
        try {
          if (child.matches(baseCss)) add(child);
        } catch {
          // ignore
        }
      }
    } else if (combinator === '+') {
      const sib = root.nextElementSibling;
      if (sib) {
        try {
          if (sib.matches(baseCss)) add(sib);
        } catch {
          // ignore
        }
      }
    } else if (combinator === '~') {
      let sib = root.nextElementSibling;
      while (sib) {
        try {
          if (sib.matches(baseCss)) add(sib);
        } catch {
          // ignore
        }
        sib = sib.nextElementSibling;
      }
    }
  }
  return result;
}

function querySingleChain(chain, root = document) {
  const tokens = tokenizeChain(chain);
  if (tokens.length === 0) return [];

  let currentRoots = [root];
  let pendingCombinator = null;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type === 'combinator') {
      pendingCombinator = token.value;
      continue;
    }
    const { baseCss, filters } = parseCompound(token.value);
    const candidates = stepCandidates(currentRoots, pendingCombinator, baseCss);
    currentRoots = applyFilters(candidates, filters);
    pendingCombinator = null;
    if (currentRoots.length === 0) return [];
  }

  return currentRoots;
}

/**
 * Query all matching DOM elements for a CSS / jQuery-extended selector.
 * @param {string} selector
 * @param {ParentNode} root
 * @returns {Element[]}
 */
export function queryAll(selector, root = document) {
  if (!selector || typeof selector !== 'string') return [];
  const branches = splitTopLevel(selector, ',');
  const seen = new Set();
  const out = [];
  for (const branch of branches) {
    if (!branch) continue;
    const matched = querySingleChain(branch, root);
    for (const el of matched) {
      if (!seen.has(el)) {
        seen.add(el);
        out.push(el);
      }
    }
  }
  return out;
}

export function queryFirst(selector, root = document) {
  return queryAll(selector, root)[0] || null;
}

export function matchesCustom(el, selector) {
  if (!el || !selector) return false;
  const branches = splitTopLevel(selector, ',');
  for (const branch of branches) {
    const tokens = tokenizeChain(branch);
    if (tokens.length === 1 && tokens[0].type === 'compound') {
      const { baseCss, filters } = parseCompound(tokens[0].value);
      try {
        if (el.matches(baseCss) && applyFilters([el], filters).length > 0) return true;
      } catch {
        // ignore
      }
    } else if (queryAll(branch).includes(el)) {
      return true;
    }
  }
  return false;
}
