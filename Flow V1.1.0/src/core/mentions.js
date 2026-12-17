/**
 * Utilities for matching image filenames and character names inside prompt text.
 */

export function stripFileExtension(filename) {
  return String(filename || '').replace(/\.[^/.]+$/, '');
}

function normalizeLower(str) {
  return Array.from(String(str || ''), (ch) => {
    const low = ch.toLowerCase();
    return low.length === ch.length ? low : ch;
  }).join('');
}

function findAllOccurrences(haystack, needle) {
  const spans = [];
  if (!needle) return spans;
  for (let idx = haystack.indexOf(needle); idx !== -1; idx = haystack.indexOf(needle, idx + 1)) {
    spans.push([idx, idx + needle.length]);
  }
  return spans;
}

/**
 * Find items from `candidates` whose resolved name appears in `prompt`,
 * excluding items whose match spans are completely shadowed by a longer candidate name.
 */
export function findMentionedItems(prompt, candidates, getName) {
  const text = normalizeLower(prompt);
  const matches = (candidates || [])
    .map((item) => {
      const name = normalizeLower(getName(item));
      return {
        item,
        name,
        spans: name ? findAllOccurrences(text, name) : [],
      };
    })
    .filter((entry) => entry.spans.length > 0);

  return matches
    .filter((entry) =>
      entry.spans.some(
        ([start, end]) =>
          !matches.some(
            (other) =>
              other.name.length > entry.name.length &&
              other.spans.some(([oStart, oEnd]) => oStart <= start && end <= oEnd)
          )
      )
    )
    .map((entry) => entry.item);
}

/**
 * Find non-overlapping ordered mention spans for image names inside prompt text.
 */
export function findImageMentionSpans(prompt, images) {
  if (!prompt || !images || images.length === 0) return [];
  const names = images.map((img) => (img?.name ? stripFileExtension(img.name) : ''));
  const text = normalizeLower(prompt);

  const raw = names.flatMap((rawName, imageIndex) => {
    const name = normalizeLower(rawName);
    if (!name) return [];
    return findAllOccurrences(text, name).map(([start, end]) => ({
      index: start,
      length: end - start,
      imageIndex,
    }));
  });

  raw.sort((a, b) => a.index - b.index || b.length - a.length);
  const resolved = [];
  let cursor = 0;
  for (const m of raw) {
    if (m.index >= cursor) {
      resolved.push(m);
      cursor = m.index + m.length;
    }
  }
  return resolved;
}

/**
 * Find non-overlapping ordered character mentions (word-boundary aware for alphanumeric names).
 */
export function findCharacterMentionSpans(prompt, characters) {
  if (!prompt || !characters || characters.length === 0) return [];
  const raw = [];

  for (let i = 0; i < characters.length; i++) {
    const name = characters[i];
    if (!name) continue;
    const escaped = name.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
    const wordBound = /^\w/.test(name) && /\w$/.test(name);
    const regex = new RegExp(wordBound ? `\\b${escaped}\\b` : escaped, 'gi');
    let match;
    while ((match = regex.exec(prompt)) !== null) {
      raw.push({
        index: match.index,
        length: match[0].length,
        characterIndex: i,
      });
    }
  }

  raw.sort((a, b) => a.index - b.index || b.length - a.length);
  const resolved = [];
  let cursor = 0;
  for (const m of raw) {
    if (m.index >= cursor) {
      resolved.push(m);
      cursor = m.index + m.length;
    }
  }
  return resolved;
}
