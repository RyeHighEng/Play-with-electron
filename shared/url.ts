export interface BaseUrlParseResult {
  ok: boolean;
  normalized?: string;
  error?: string;
}

export function parseUserBaseUrl(input: string): BaseUrlParseResult {
  const raw = input.trim();

  if (!raw) {
    return {
      ok: false,
      error: 'Enter a valid URL.',
    };
  }

  if (raw.startsWith('localhost:')) {
    return validateAbsoluteUrl(`http://${raw}`);
  }

  if (raw.startsWith('http://') || raw.startsWith('https://')) {
    return validateAbsoluteUrl(raw);
  }

  if (raw.startsWith('www.')) {
    return validateAbsoluteUrl(`https://${raw}`);
  }

  const dotCount = (raw.match(/\./g) ?? []).length;
  if (dotCount >= 1) {
    return validateAbsoluteUrl(`https://www.${raw}`);
  }

  return {
    ok: false,
    error:
      'Enter a valid URL. Use forms like `www.example.com`, `example.com`, `https://www.example.com`, or `localhost:3000`.',
  };
}

function validateAbsoluteUrl(value: string): BaseUrlParseResult {
  try {
    return {
      ok: true,
      normalized: new URL(value).toString(),
    };
  } catch {
    return {
      ok: false,
      error: 'Enter a valid URL.',
    };
  }
}
