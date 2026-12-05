import type { WordstatConfig } from "./types.js";

/** Default Yandex Cloud Search API host. */
export const DEFAULT_API_BASE = "https://searchapi.api.cloud.yandex.net";

/**
 * A malformed environment variable. Thrown instead of exiting on the spot so
 * index.ts can carry the problem into the session (degraded start) and report
 * it; `reason` is the machine-readable code that ships with that ping (never a
 * variable's value). A *missing* variable is NOT a ConfigError — see loadConfig.
 */
export class ConfigError extends Error {
  readonly reason: string;

  constructor(message: string, reason: string) {
    super(message);
    this.name = "ConfigError";
    this.reason = reason;
  }
}

/**
 * The first character of `value` that fetch cannot put into an HTTP header, or
 * undefined. fetch (undici) rejects a header value holding a character above
 * U+00FF, or a NUL, CR or LF inside it, with a bare TypeError ("Cannot convert
 * argument to a ByteString…") — which used to surface as an internal error after
 * three retries. Surrounding spaces, tabs and line breaks are skipped the way
 * fetch trims them, so a key pasted with a trailing newline keeps working.
 * `position` is 1-based, in characters of the value as written.
 */
export function unsendableHeaderChar(value: string): { char: string; position: number } | undefined {
  const lead = value.length - value.replace(/^[\t\n\r ]+/, "").length;
  const core = value.slice(lead).replace(/[\t\n\r ]+$/, "");
  let position = lead;
  for (const char of core) {
    position++;
    const code = char.codePointAt(0) ?? 0;
    if (code > 0xff || code === 0x00 || code === 0x0a || code === 0x0d) return { char, position };
  }
  return undefined;
}

/**
 * Builds the client config from environment variables.
 *
 * Missing credentials are NOT an error here: the server starts anyway and the
 * check happens per tool call (CredentialsError in client.ts), so an
 * unconfigured install completes the MCP handshake and the model can tell the
 * user which variable to set — instead of dying before `initialize` and leaving
 * a silent red cross. There is no in-chat login for an API key: the fix is the
 * operator setting the variables and restarting the server.
 *
 * A key that cannot be sent at all (see unsendableHeaderChar) is a ConfigError
 * with reason `invalid_api_key`: index.ts starts degraded and every tool call
 * answers with this message.
 *
 *   WORDSTAT_API_KEY    Yandex Cloud Search API key
 *   WORDSTAT_FOLDER_ID  Yandex Cloud folder id
 *   WORDSTAT_LANG       Accept-Language (default ru)
 *   WORDSTAT_API_BASE   API root override (default Yandex Cloud Search API)
 */
export function loadConfig(): WordstatConfig {
  const timeoutMs = Number(process.env.WORDSTAT_TIMEOUT_MS);
  const maxRetries = Number(process.env.WORDSTAT_MAX_RETRIES);

  // An empty string reads as absent, never as an empty credential.
  const token = process.env.WORDSTAT_API_KEY || undefined;
  const bad = token === undefined ? undefined : unsendableHeaderChar(token);
  if (bad) {
    const code = `U+${(bad.char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;
    const shown = /[\0\n\r]/.test(bad.char) ? code : `«${bad.char}» (${code})`;
    throw new ConfigError(
      `WORDSTAT_API_KEY содержит символ ${shown} на позиции ${bad.position}: его нельзя передать в ` +
        "HTTP-заголовке Authorization, и в настоящем API-ключе Yandex Cloud таких символов нет. " +
        "Похоже, вместо ключа вставлен текст-заглушка или ключ скопирован с кириллицей. Это не сбой " +
        "сети — повторный вызов не поможет: впишите ключ в WORDSTAT_API_KEY в конфигурации " +
        "MCP-клиента и перезапустите сервер.",
      "invalid_api_key",
    );
  }

  return {
    token,
    folderId: process.env.WORDSTAT_FOLDER_ID || undefined,
    apiBase: process.env.WORDSTAT_API_BASE || DEFAULT_API_BASE,
    lang: process.env.WORDSTAT_LANG || "ru",
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 60_000,
    maxRetries: Number.isFinite(maxRetries) && maxRetries >= 0 ? maxRetries : 3,
  };
}
