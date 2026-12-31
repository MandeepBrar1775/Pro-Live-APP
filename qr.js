// QR Code version 5, low error correction, byte mode, mask 0.
// Supports up to 106 UTF-8 bytes, enough for most temporary invite URLs.
function makeQr(text) {
  const bytes = [...new TextEncoder().encode(text)];
  if (bytes.length > 106) throw new Error('Invite URL is too long for the QR code. Copy the link instead.');
  const bits = [];
  const append = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1); };
  append(4, 4); append(bytes.length, 8); bytes.forEach(b => append(b, 8));
  append(0, Math.min(4, 864 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => a * 2 + b, 0));
  for (let i = 0; data.length < 108; i++) data.push(i % 2 ? 0x11 : 0xec);
  function mul(x, y) { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; } return z; }
  let gen = [1]; let root = 1;
  for (let i = 0; i < 26; i++) { const next = Array(gen.length + 1).fill(0); gen.forEach((v, j) => { next[j] ^= v; next[j + 1] ^= mul(v, root); }); gen = next; root = mul(root, 2); }
  const rem = Array(26).fill(0);
  for (const b of data) { const factor = b ^ rem.shift(); rem.push(0); for (let j = 0; j < 26; j++) rem[j] ^= mul(gen[j + 1], factor); }
  const code = data.concat(rem), n = 37;
  const grid = Array.from({ length: n }, () => Array(n).fill(null));
  const set = (x, y, v) => { if (x >= 0 && y >= 0 && x < n && y < n) grid[y][x] = !!v; };
  function finder(cx, cy) { for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)); set(cx + dx, cy + dy, d !== 2 && d !== 4); } }
  finder(3, 3); finder(n - 4, 3); finder(3, n - 4);
  for (let i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(30 + x, 30 + y, Math.max(Math.abs(x), Math.abs(y)) !== 1);
  const fmt = 0x77c4, bit = i => (fmt >>> i) & 1;
  for (let i = 0; i <= 5; i++) set(8, i, bit(i));
  set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) set(n - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) set(8, n - 15 + i, bit(i));
  set(8, n - 8, true);
  let pos = 0, up = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < n; v++) { const y = up ? n - 1 - v : v;
      for (let j = 0; j < 2; j++) { const x = right - j; if (grid[y][x] !== null) continue;
        const b = pos < code.length * 8 ? (code[pos >>> 3] >>> (7 - (pos & 7))) & 1 : 0;
        set(x, y, b ^ ((x + y) % 2 === 0 ? 1 : 0)); pos++;
      }
    }
    up = !up;
  }
  let d = '';
  grid.forEach((row, y) => row.forEach((v, x) => { if (v) d += `M${x + 4},${y + 4}h1v1h-1z`; }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 45 45" shape-rendering="crispEdges" role="img" aria-label="Invite QR code"><rect width="45" height="45" fill="white"/><path d="${d}" fill="#111"/></svg>`;
}
