// Some model gateways emit literal line breaks inside otherwise valid JSON strings.
export function parseModelJson(response) {
  const json = response.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(json);
  } catch (originalError) {
    let inString = false;
    let escaped = false;
    let repaired = '';
    for (const char of json) {
      const code = char.charCodeAt(0);
      if (inString && code < 0x20) {
        repaired += `\\u${code.toString(16).padStart(4, '0')}`;
        escaped = false;
        continue;
      }
      repaired += char;
      if (escaped) { escaped = false; continue; }
      if (inString && char === '\\') { escaped = true; continue; }
      if (char === '"') inString = !inString;
    }
    try { return JSON.parse(repaired); }
    catch { throw originalError; }
  }
}
