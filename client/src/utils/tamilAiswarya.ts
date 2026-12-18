/**
 * Transliterates standard Unicode Tamil text into legacy Tamil-Aiswarya (Bamini-compatible) encoding
 * so web previews and exported PDFs render with the exact `tamil_aishwarya.ttf` font used in the passbook .docx.
 */

const INDEPENDENT_VOWELS: Record<string, string> = {
  '\u0B85': 'm', // அ
  '\u0B86': 'M', // ஆ
  '\u0B87': ',', // இ
  '\u0B88': '<', // ஈ
  '\u0B89': 'c', // உ
  '\u0B8A': 'C', // ஊ
  '\u0B8E': 'v', // எ
  '\u0B8F': 'V', // ஏ
  '\u0B90': 'I', // ஐ
  '\u0B92': 'x', // ஒ
  '\u0B93': 'X', // ஓ
  '\u0B94': 'xs', // ஔ
  '\u0B83': '@' // ஃ
};

const CONSONANTS: Record<string, string> = {
  '\u0B95': 'f', // க
  '\u0B99': "'", // ங
  '\u0B9A': 'r', // ச
  '\u0B9E': '"', // ஞ
  '\u0B9F': 'l', // ட
  '\u0BA3': 'z', // ண
  '\u0BA4': 'j', // த
  '\u0BA8': 'e', // ந
  '\u0BAA': 'g', // ப
  '\u0BAE': 'k', // ம
  '\u0BAF': 'a', // ய
  '\u0BB0': 'u', // ர
  '\u0BB2': 'y', // ல
  '\u0BB5': 't', // வ
  '\u0BB4': 'H', // ழ
  '\u0BB3': 's', // ள
  '\u0BB1': 'w', // ற
  '\u0BA9': 'd', // ன
  '\u0B9C': '$', // ஜ
  '\u0BB7': '#', // ஷ
  '\u0BB8': '!', // ஸ
  '\u0BB9': 'Q' // ஹ
};

const U_FORMS: Record<string, string> = {
  '\u0B95': 'F', // கு
  '\u0B99': "'[", // ஙு
  '\u0B9A': 'R', // சு
  '\u0B9E': '"[', // ஞு
  '\u0B9F': 'L', // டு
  '\u0BA3': 'q', // ணு
  '\u0BA4': 'J', // து
  '\u0BA8': 'E', // நு
  '\u0BAA': 'g[', // பு
  '\u0BAE': 'K', // மு
  '\u0BAF': 'a[', // யு
  '\u0BB0': 'U', // ரு
  '\u0BB2': 'Y', // லு
  '\u0BB5': 't[', // வு
  '\u0BB4': 'G', // ழு
  '\u0BB3': 'S', // ளு
  '\u0BB1': 'W', // று
  '\u0BA9': 'D', // னு
  '\u0B9C': '$[', // ஜு
  '\u0BB7': '#[', // ஷு
  '\u0BB8': '![', // ஸு
  '\u0BB9': 'Q[' // ஹு
};

const UU_FORMS: Record<string, string> = {
  '\u0B95': 'T', // கூ
  '\u0B99': "'{", // ஙூ
  '\u0B9A': 'N', // சூ
  '\u0B9E': '"{', // ஞூ
  '\u0B9F': '?', // டூ
  '\u0BA3': 'Z', // ணூ
  '\u0BA4': 'J}', // தூ
  '\u0BA8': 'E}', // நூ
  '\u0BAA': 'g{', // பூ
  '\u0BAE': '\\', // மூ
  '\u0BAF': 'a{', // யூ
  '\u0BB0': 'A', // ரூ
  '\u0BB2': 'Y}', // லூ
  '\u0BB5': 't{', // வூ
  '\u0BB4': '=', // ழூ
  '\u0BB3': '~', // ளூ
  '\u0BB1': 'W}', // றூ
  '\u0BA9': 'B', // னூ
  '\u0B9C': '${', // ஜூ
  '\u0BB7': '#{', // ஷூ
  '\u0BB8': '!{', // ஸூ
  '\u0BB9': 'Q{' // ஹூ
};

function getPulliChar(consonantUnicode: string): string {
  if (consonantUnicode === '\u0BA3') return ':'; // ண்
  if (consonantUnicode === '\u0BAF') return ';'; // ய்
  return ']';
}

export function unicodeTamilToAiswarya(input: string): string {
  if (!input) return '';
  let out = '';
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    // Check ஶ்ரீ or ஸ்ரீ -> '_'
    if (
      (ch === '\u0BB6' || ch === '\u0BB8') &&
      input[i + 1] === '\u0BCD' &&
      input[i + 2] === '\u0BB0' &&
      input[i + 3] === '\u0BC0'
    ) {
      out += '_';
      i += 4;
      continue;
    }

    // Check க்ஷ (+ optional vowel sign) -> '&'
    if (ch === '\u0B95' && input[i + 1] === '\u0BCD' && input[i + 2] === '\u0BB7') {
      const nextSign = input[i + 3] || '';
      if (nextSign === '\u0BCD') {
        out += '&]';
        i += 4;
      } else if (nextSign === '\u0BBE') {
        out += '&h';
        i += 4;
      } else if (nextSign === '\u0BBF') {
        out += '&p';
        i += 4;
      } else if (nextSign === '\u0BC0') {
        out += '&P';
        i += 4;
      } else if (nextSign === '\u0BC1') {
        out += '&[';
        i += 4;
      } else if (nextSign === '\u0BC2') {
        out += '&{';
        i += 4;
      } else if (nextSign === '\u0BC6') {
        out += 'b&';
        i += 4;
      } else if (nextSign === '\u0BC7') {
        out += 'n&';
        i += 4;
      } else if (nextSign === '\u0BC8') {
        out += 'i&';
        i += 4;
      } else if (nextSign === '\u0BCA') {
        out += 'b&h';
        i += 4;
      } else if (nextSign === '\u0BCB') {
        out += 'n&h';
        i += 4;
      } else if (nextSign === '\u0BCC') {
        out += 'b&s';
        i += 4;
      } else {
        out += '&';
        i += 3;
      }
      continue;
    }

    if (INDEPENDENT_VOWELS[ch]) {
      out += INDEPENDENT_VOWELS[ch];
      i += 1;
      continue;
    }

    if (CONSONANTS[ch]) {
      const base = CONSONANTS[ch];
      const next = input[i + 1] || '';

      // Vowel signs / virama
      if (next === '\u0BCD') {
        // Virama / pulli (note: ர் in Tamil-Aiswarya/Bamini uses straight stem 'h]' rather than curved 'u]')
        if (ch === '\u0BB0') {
          out += 'h]';
        } else {
          out += base + getPulliChar(ch);
        }
        i += 2;
      } else if (next === '\u0BBE') {
        // ா
        out += base + 'h';
        i += 2;
      } else if (next === '\u0BBF') {
        // ி (special cases: டி = 'o', ரி uses straight stem 'hp')
        if (ch === '\u0B9F') out += 'o';
        else if (ch === '\u0BB0') out += 'hp';
        else out += base + 'p';
        i += 2;
      } else if (next === '\u0BC0') {
        // ீ (special cases: டீ = 'O', ரீ uses straight stem 'hP')
        if (ch === '\u0B9F') out += 'O';
        else if (ch === '\u0BB0') out += 'hP';
        else out += base + 'P';
        i += 2;
      } else if (next === '\u0BC1') {
        // ு
        out += U_FORMS[ch] || base + '[';
        i += 2;
      } else if (next === '\u0BC2') {
        // ூ
        out += UU_FORMS[ch] || base + '{';
        i += 2;
      } else if (next === '\u0BC6') {
        // ெ
        out += 'b' + base;
        i += 2;
      } else if (next === '\u0BC7') {
        // ே
        out += 'n' + base;
        i += 2;
      } else if (next === '\u0BC8') {
        // ை
        out += 'i' + base;
        i += 2;
      } else if (next === '\u0BCA') {
        // ொ
        out += 'b' + base + 'h';
        i += 2;
      } else if (next === '\u0BCB') {
        // ோ
        out += 'n' + base + 'h';
        i += 2;
      } else if (next === '\u0BCC') {
        // ௌ
        out += 'b' + base + 's';
        i += 2;
      } else {
        out += base;
        i += 1;
      }
      continue;
    }

    // Fallback for any other character
    out += ch;
    i += 1;
  }

  return out;
}

export interface MixedTextSegment {
  text: string;
  isTamil: boolean;
}

/**
 * Splits text into Tamil runs (for Tamil-Aiswarya font) and non-Tamil runs (for Times New Roman font)
 * so punctuation/English/numbers never get mapped to Tamil glyphs inside `tamil_aishwarya.ttf`.
 */
export function splitAiswaryaSegments(input: string): MixedTextSegment[] {
  if (!input) return [];
  const regex = /([\u0B80-\u0BFF]+(?:\s+[\u0B80-\u0BFF]+)*)/g;
  const segments: MixedTextSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ text: input.slice(lastIndex, match.index), isTamil: false });
    }
    segments.push({ text: unicodeTamilToAiswarya(match[0]), isTamil: true });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < input.length) {
    segments.push({ text: input.slice(lastIndex), isTamil: false });
  }
  return segments;
}

const PULLI_DOT_CENTER_FROM_RIGHT: Record<string, number> = {
  ']': 262,
  ';': 392,
  ':': 612
};

// Geometric horizontal center of each consonant glyph (UPEM=1000), measured from its advance right edge in tamil_aishwarya.ttf
const CONSONANT_CENTER_FROM_RIGHT: Record<string, number> = {
  f: 315.5, // க்
  "'": 366.5, // ங்
  r: 270.0, // ச்
  '"': 441.5, // ஞ்
  l: 289.0, // ட்
  z: 558.5, // ண்
  j: 317.5, // த்
  e: 305.5, // ந்
  g: 251.0, // ப்
  k: 320.0, // ம்
  a: 346.0, // ய்
  h: 218.0, // ர்
  u: 218.0, // ர் (curved fallback)
  y: 373.0, // ல்
  t: 374.0, // வ்
  H: 321.0, // ழ்
  s: 402.0, // ள்
  w: 305.5, // ற்
  d: 413.0, // ன்
  $: 382.5, // ஜ்
  '#': 485.0, // ஷ்
  '!': 487.0, // ஸ்
  Q: 566.5, // ஹ்
  '&': 588.0 // க்ஷ்
};

export interface AiswaryaGlyphPart {
  text: string;
  /** Horizontal shift in em units so zero-advance pulli dot glyphs align over the exact geometric center of the base consonant. */
  pulliShiftEm?: number;
}

export function splitAiswaryaPulliRuns(aiswaryaText: string): AiswaryaGlyphPart[] {
  if (!aiswaryaText) return [];
  const parts: AiswaryaGlyphPart[] = [];
  let buf = '';

  for (let i = 0; i < aiswaryaText.length; i++) {
    const ch = aiswaryaText[i];
    const dotFromRight = PULLI_DOT_CENTER_FROM_RIGHT[ch];
    if (dotFromRight !== undefined && i > 0) {
      const baseFromRight = CONSONANT_CENTER_FROM_RIGHT[aiswaryaText[i - 1]];
      if (baseFromRight !== undefined) {
        const shiftEm = Number(((dotFromRight - baseFromRight) / 1000).toFixed(4));
        if (Math.abs(shiftEm) >= 0.001) {
          if (buf) {
            parts.push({ text: buf });
            buf = '';
          }
          parts.push({ text: ch, pulliShiftEm: shiftEm });
          continue;
        }
      }
    }
    buf += ch;
  }

  if (buf) parts.push({ text: buf });
  return parts;
}
