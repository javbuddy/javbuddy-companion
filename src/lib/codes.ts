/**
 * Finds release-code *candidates* in text. It only decides what looks like a code; matching a candidate against the
 * library (case, hyphens, zero-padding, distributor prefixes) is Javbuddy's job (POST /api/v1/movies/status).
 */

export interface DetectOptions {
  /** Also accept lower- or mixed-case codes ("abp-123"). Off by default: more matches, more noise. */
  ignoreCase: boolean;
  /** Also accept codes without a hyphen ("ABP123", 3–5 digits). Off by default. */
  allowNoHyphen: boolean;
}

export const DEFAULT_DETECT_OPTIONS: DetectOptions = { ignoreCase: false, allowNoHyphen: false };

export interface CodeMatch {
  /** Offset of the match in the text. */
  index: number;
  /** Length of the matched text. */
  length: number;
  /** The code as sent to Javbuddy: upper case, "LETTERS-DIGITS" (or "FC2-PPV-DIGITS"). */
  code: string;
}

/**
 * Letter parts that look like codes but almost never are. Keeps "UTF-8", "COVID-19", "SHA-256", "ISO-9001",
 * "RTX-4090" and similar from getting a badge.
 */
const DENYLIST = new Set([
  'AES', 'AM', 'ANSI', 'API', 'ARM', 'BMW', 'BS', 'CET', 'CEST', 'CH', 'COVID', 'CPU', 'CVE', 'DDR', 'DIN', 'DVD',
  'ECMA', 'EN', 'ES', 'EST', 'EU', 'FIFA', 'GB', 'GMT', 'GPT', 'GPU', 'GT', 'GTX', 'HD', 'HDMI', 'HTTP', 'HTTPS',
  'ID', 'IEC', 'IEEE', 'IOS', 'IP', 'IPV', 'ISBN', 'ISO', 'JIS', 'JST', 'KB', 'LPDDR', 'MB', 'MD', 'MERS', 'MIL',
  'MP', 'NO', 'PCIE', 'PG', 'PM', 'PR', 'PS', 'PST', 'RFC', 'RSA', 'RTX', 'RX', 'SARS', 'SHA', 'SSL', 'TB', 'TLS',
  'TOP', 'TV', 'UK', 'UN', 'US', 'USB', 'UTC', 'UTF', 'VER', 'WIN', 'XP',
]);

// Not preceded by a letter or digit, so "XABP-123" and "v2ABP-123" don't match inside a longer token.
const BEFORE = '(?<![A-Za-z0-9])';

function fc2Pattern(): RegExp {
  // FC2-PPV-1234567, FC2 PPV 1234567, FC2-1234567, FC2PPV1234567. Always case-insensitive: sites write it every way.
  return new RegExp(`${BEFORE}FC2[-_ ]?(?:PPV[-_ ]?)?(\\d{5,8})(?!\\d)`, 'gi');
}

function hyphenPattern(ignoreCase: boolean): RegExp {
  // Optional numeric distributor prefix (300MIUM-123, 118ABP-001), 2–6 letters, hyphen, 2–5 digits. A trailing
  // letter suffix ("SSIS-001ch", "ABP-123C") is allowed and not part of the code; more digits are not.
  return new RegExp(`${BEFORE}(\\d{0,4})([A-Z]{2,6})-(\\d{2,5})(?!\\d)`, ignoreCase ? 'gi' : 'g');
}

function noHyphenPattern(ignoreCase: boolean): RegExp {
  return new RegExp(`${BEFORE}(\\d{0,4})([A-Z]{2,6})(\\d{3,5})(?![A-Za-z0-9])`, ignoreCase ? 'gi' : 'g');
}

/** Cheap test before running the regexes: a code needs a letter and a digit and at least 4 characters. */
export function mightContainCode(text: string): boolean {
  return text.length >= 4 && /\d/.test(text) && /[A-Za-z]/.test(text);
}

/** Every code candidate in the text, in order, without overlaps (FC2 wins over the generic patterns). */
export function findCodes(text: string, options: DetectOptions = DEFAULT_DETECT_OPTIONS): CodeMatch[] {
  if (!mightContainCode(text)) return [];
  const found: CodeMatch[] = [];

  for (const m of text.matchAll(fc2Pattern())) {
    found.push({ index: m.index, length: m[0].length, code: `FC2-PPV-${m[1]}` });
  }

  const generic = [hyphenPattern(options.ignoreCase)];
  if (options.allowNoHyphen) generic.push(noHyphenPattern(options.ignoreCase));
  for (const pattern of generic) {
    for (const m of text.matchAll(pattern)) {
      const prefix = m[1] ?? '';
      const letters = (m[2] ?? '').toUpperCase();
      const digits = m[3] ?? '';
      if (letters === 'FC' && digits.length >= 5) continue; // FC2 handled above
      if (DENYLIST.has(letters)) continue;
      found.push({ index: m.index, length: m[0].length, code: `${prefix}${letters}-${digits}` });
    }
  }

  found.sort((a, b) => a.index - b.index || b.length - a.length);
  const result: CodeMatch[] = [];
  let end = -1;
  for (const match of found) {
    if (match.index >= end) {
      result.push(match);
      end = match.index + match.length;
    }
  }
  return result;
}
