const LEVELS = {
  DEBUG: 10,
  INFO: 20,
  SUCCESS: 20,
  WARN: 30,
  ERROR: 40,
};

const REDACT_PATTERNS = [
  /Bearer\s+[A-Za-z0-9._\-]+/gi,
  /("token"\s*:\s*")[^"]+(")/gi,
  /("password"\s*:\s*")[^"]+(")/gi,
];

function redact(text) {
  let out = String(text);
  out = out.replace(REDACT_PATTERNS[0], 'Bearer [REDACTED]');
  out = out.replace(REDACT_PATTERNS[1], '$1[REDACTED]$2');
  out = out.replace(REDACT_PATTERNS[2], '$1[REDACTED]$2');
  return out;
}

function shouldLog(level) {
  const configured = (process.env.LOG_LEVEL || 'INFO').toUpperCase();
  const minLevel = LEVELS[configured] ?? LEVELS.INFO;
  return (LEVELS[level] ?? LEVELS.INFO) >= minLevel;
}

function emit(stream, tag, message, meta) {
  if (!shouldLog(tag)) return;
  const ts = new Date().toISOString();
  const line = `[${tag}] ${ts} ${redact(message)}`;
  if (meta !== undefined) {
    if (meta instanceof Error) {
      stream.write(`${line} | ${redact(meta.message)}\n`);
    } else if (typeof meta === 'string') {
      stream.write(`${line} | ${redact(meta)}\n`);
    } else {
      try {
        stream.write(`${line} | ${redact(JSON.stringify(meta))}\n`);
      } catch {
        stream.write(`${line}\n`);
      }
    }
  } else {
    stream.write(`${line}\n`);
  }
}

export const logger = {
  debug: (msg, meta) => emit(process.stdout, 'DEBUG', msg, meta),
  info: (msg, meta) => emit(process.stdout, 'INFO', msg, meta),
  success: (msg, meta) => emit(process.stdout, 'SUCCESS', msg, meta),
  warn: (msg, meta) => emit(process.stderr, 'WARN', msg, meta),
  error: (msg, meta) => emit(process.stderr, 'ERROR', msg, meta),
};
