/**
 * Lightweight, zero-dependency YAML parser supporting Ansible playbooks and inventories.
 */
export function parseYaml(source) {
  const tokens = tokenizeLines(source);
  if (tokens.length === 0) {
    return null;
  }
  const { value } = parseBlock(tokens, 0, tokens[0].indent);
  return value;
}

function tokenizeLines(source) {
  const lines = source.split(/\r?\n/);
  const tokens = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const stripped = stripComment(raw);
    if (!stripped.trim()) {
      continue;
    }
    const indent = stripped.length - stripped.trimStart().length;
    tokens.push({
      lineNo: i + 1,
      indent,
      text: stripped.trim()
    });
  }
  return tokens;
}

function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote && line[i - 1] !== '\\') {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseBlock(tokens, startIdx, expectedIndent) {
  if (startIdx >= tokens.length) {
    return { value: null, nextIdx: startIdx };
  }
  if (tokens[startIdx].text.startsWith('- ') || tokens[startIdx].text === '-') {
    return parseSequence(tokens, startIdx, expectedIndent);
  }
  return parseMapping(tokens, startIdx, expectedIndent);
}

function parseSequence(tokens, startIdx, seqIndent) {
  const items = [];
  let idx = startIdx;

  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (tok.indent < seqIndent) {
      break;
    }
    if (tok.indent > seqIndent) {
      throw new Error(`Unexpected indentation at YAML line ${tok.lineNo}`);
    }
    if (!(tok.text.startsWith('- ') || tok.text === '-')) {
      break;
    }

    const afterDash = tok.text === '-' ? '' : tok.text.slice(2).trim();
    if (!afterDash) {
      idx++;
      if (idx < tokens.length && tokens[idx].indent > seqIndent) {
        const nested = parseBlock(tokens, idx, tokens[idx].indent);
        items.push(nested.value);
        idx = nested.nextIdx;
      } else {
        items.push(null);
      }
      continue;
    }

    const colonPos = findKeyColon(afterDash);
    if (colonPos !== -1) {
      // Inline mapping item on the `- key: val` line
      const itemIndent = seqIndent + 2;
      const synthetic = { lineNo: tok.lineNo, indent: itemIndent, text: afterDash };
      const mapResult = parseMappingFromSynthetic(synthetic, tokens, idx + 1, itemIndent);
      items.push(mapResult.value);
      idx = mapResult.nextIdx;
    } else {
      items.push(parseScalar(afterDash));
      idx++;
    }
  }

  return { value: items, nextIdx: idx };
}

function parseMapping(tokens, startIdx, mapIndent) {
  return parseMappingEntries({}, tokens, startIdx, mapIndent);
}

function parseMappingFromSynthetic(firstToken, tokens, afterFirstIdx, mapIndent) {
  const obj = {};
  const firstEntry = parseMappingEntry(firstToken, tokens, afterFirstIdx, mapIndent);
  if (!isForbiddenKey(firstEntry.key)) {
    obj[firstEntry.key] = firstEntry.val;
  }
  return parseMappingEntries(obj, tokens, firstEntry.nextIdx, mapIndent);
}

function parseMappingEntries(obj, tokens, startIdx, mapIndent) {
  let idx = startIdx;

  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (tok.indent < mapIndent) {
      break;
    }
    if (tok.indent > mapIndent) {
      throw new Error(`Unexpected indentation at YAML line ${tok.lineNo}`);
    }
    if (tok.text.startsWith('- ') || tok.text === '-') {
      break;
    }
    const res = parseMappingEntry(tok, tokens, idx + 1, mapIndent);
    if (!isForbiddenKey(res.key)) {
      obj[res.key] = res.val;
    }
    idx = res.nextIdx;
  }

  return { value: obj, nextIdx: idx };
}

function parseMappingEntry(tok, tokens, nextIdx, parentIndent) {
  const colonPos = findKeyColon(tok.text);
  if (colonPos === -1) {
    throw new Error(`Expected key: value at YAML line ${tok.lineNo}: "${tok.text}"`);
  }
  const key = parseScalar(tok.text.slice(0, colonPos).trim());
  const rawVal = tok.text.slice(colonPos + 1).trim();

  if (rawVal.length > 0) {
    return { key: String(key), val: parseScalar(rawVal), nextIdx };
  }

  if (nextIdx < tokens.length) {
    const child = tokens[nextIdx];
    const isChildSequence = (child.text.startsWith('- ') || child.text === '-') && child.indent >= parentIndent;
    if (child.indent > parentIndent || isChildSequence) {
      const nested = parseBlock(tokens, nextIdx, child.indent);
      return { key: String(key), val: nested.value, nextIdx: nested.nextIdx };
    }
  }

  return { key: String(key), val: null, nextIdx };
}

function findKeyColon(text) {
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote && text[i - 1] !== '\\') {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ':' && (i === text.length - 1 || /\s/.test(text[i + 1]))) {
      return i;
    }
  }
  return -1;
}

function isForbiddenKey(key) {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function parseScalar(raw) {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  if (trimmed === 'true' || trimmed === 'True') return true;
  if (trimmed === 'false' || trimmed === 'False') return false;
  if (trimmed === 'null' || trimmed === '~') return null;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}
