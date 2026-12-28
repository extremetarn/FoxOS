// A batch of cards joined already-terminated Chinese sentences with another
// separator. Keep the original stop. Don't rewrite literals or arbitrary data.
const proseKeys = new Set([
  'applies',
  'excludes',
  'principle',
  'metrics',
  'comparison',
  'recheck',
  'decide',
  '采用理由',
  '复核条件',
])

// Exactly two marks after a word, between clauses or at a line end.
const seam = /([\p{Script=Han}A-Za-z0-9])。[。，](?=[ \t]*(?:[\p{Script=Han}A-Za-z0-9−\r\n]|$))/gu
const literals =
  /(```[\s\S]*?(?:```|$)|`[^`\n]*`|“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"\n]*"|'[^'\n]*'|https?:\/\/\S+|。[。，][ \t]*(?:或者?|和|、)[ \t]*。[。，])/gu

export function cardText(key, value) {
  if (!proseKeys.has(key) || typeof value !== 'string' || !/。[。，]/u.test(value)) return value
  return value
    .split(literals)
    .map((part, i) => (i % 2 ? part : part.replace(seam, '$1。')))
    .join('')
}

// Read views use a copy. On local writes only touch newly authored text, so a
// partial revision cannot accidentally change an existing validation boundary.
export function cardProse(fields, previous) {
  const result = { ...fields }
  for (const key of proseKeys) {
    if (typeof fields[key] === 'string' && fields[key] !== previous?.[key])
      result[key] = cardText(key, fields[key])
  }
  return result
}
