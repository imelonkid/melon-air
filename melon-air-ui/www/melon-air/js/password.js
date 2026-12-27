// Omit ambiguous glyphs, QR delimiters and quotes.
export function generatePassword(length = 16) {
  const groups = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789', '!@#$%&*+-=?_'];
  const random = new Uint32Array(1);
  const index = n => {
    const max = 2 ** 32 - (2 ** 32 % n);
    do crypto.getRandomValues(random); while (random[0] >= max);
    return random[0] % n;
  };
  const pick = chars => chars[index(chars.length)];
  const chars = groups.map(pick);
  const all = groups.join('');
  while (chars.length < length) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = index(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}
