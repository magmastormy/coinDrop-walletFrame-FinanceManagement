/**
 * IP helpers shared by the IP/geo middleware and the integration model.
 */

/**
 * Normalise an address: IPv4-mapped IPv6 (::ffff:1.2.3.4) becomes plain IPv4 and the IPv6
 * loopback becomes 127.0.0.1, so comparisons and CIDR checks see one format
 * @param {string} ip - Raw address
 * @returns {string|null} Normalised address
 */
const normalizeIP = (ip) => {
  if (!ip || typeof ip !== 'string') return null;
  const trimmed = ip.trim();
  if (trimmed === '::1') return '127.0.0.1';
  const mapped = trimmed.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
  return mapped ? mapped[1] : trimmed;
};

const toIPv4Int = (ip) => {
  const parts = String(ip).split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
    value = value * 256 + Number(part);
  }
  return value;
};

/**
 * Check if an IPv4 address is inside a CIDR range. Anything that is not valid IPv4 never matches.
 * @param {string} ip - Address to check
 * @param {string} cidr - Range such as 192.168.1.0/24 (a bare address means /32)
 * @returns {boolean} Whether the address is in range
 */
const isIPInCIDR = (ip, cidr) => {
  const [range, bits = '32'] = String(cidr).split('/');
  const mask = Number(bits);
  const ipInt = toIPv4Int(normalizeIP(ip));
  const rangeInt = toIPv4Int(range);
  if (ipInt === null || rangeInt === null || !Number.isInteger(mask) || mask < 0 || mask > 32) {
    return false;
  }
  if (mask === 0) return true; // 0.0.0.0/0 matches everything; a 32-bit shift by 32 would not
  const size = 2 ** (32 - mask);
  return Math.floor(ipInt / size) === Math.floor(rangeInt / size);
};

module.exports = { normalizeIP, isIPInCIDR };
