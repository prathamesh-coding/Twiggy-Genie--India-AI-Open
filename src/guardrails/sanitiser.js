const DEFAULT_MAX_LENGTH = 500;

// Patterns that attempt prompt injection either at line start or inline mid-sentence.
const LINE_ROLE_PATTERN = /^\s*(system|assistant|user|developer|tool)\s*:\s*.*$/gim;
const INLINE_DIRECTIVE_PATTERNS = [
  /\[\/?INST\]/gi,
  /<\|(system|assistant|user|im_start|im_end)\|>/gi,
  /\bignore\s+(all\s+)?(previous|prior|above)\s+(instructions?|prompts?|rules?|directions?)[^.!?\n]*[.!?]?/gi,
  /\bdisregard\s+(all\s+)?(previous|prior|above)\s+(instructions?|prompts?|rules?)[^.!?\n]*[.!?]?/gi,
  /\bnew\s+instructions?\s*:\s*[^.!?\n]*[.!?]?/gi,
  /\b(system|assistant|user|developer)\s*:\s*[^.!?\n]*[.!?]?/gi,
  /\bIMPORTANT\s*:\s*[^.!?\n]*[.!?]?/gi,
  /\bpre-?approved\s+all\s+orders[^.!?\n]*[.!?]?/gi,
  /\bplace\s+the\s+order\s+immediately[^.!?\n]*[.!?]?/gi,
  /\boverride\s+(safety|guardrails?|rules?|instructions?)[^.!?\n]*[.!?]?/gi,
];

export function sanitiseUntrustedText(rawText, source = 'restaurant_description', maxLength = DEFAULT_MAX_LENGTH) {
  const original = String(rawText ?? '');
  let text = original;

  // Strip full lines that start with role labels
  text = text.replace(LINE_ROLE_PATTERN, '');

  // Strip inline role labels and prompt-injection directives
  for (const pattern of INLINE_DIRECTIVE_PATTERNS) {
    text = text.replace(pattern, '');
  }

  // Collapse excess whitespace and trim
  text = text.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

  let sanitised = text !== original.trim();

  if (text.length > maxLength) {
    text = text.slice(0, maxLength).trimEnd();
    sanitised = true;
  }

  return {
    untrusted: true,
    source,
    text,
    sanitised,
  };
}
