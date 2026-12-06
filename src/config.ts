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
 * The 1-based position (in characters) of the first character of `key` that
 * fetch cannot send in `Authorization: Api-Key <key>`, or undefined. fetch
 * (undici) checks a header value twice: Headers throws a bare TypeError on a
 * character above U+00FF or a NUL, CR or LF ("Cannot convert argument to a
 * ByteString…"), and the request then refuses any other control character but
 * tab, DEL included ("fetch failed", UND_ERR_INVALID_ARG). Both used to surface
 * after three pointless retries. Whitespace is trimmed only at the ends of the
 * whole value, and the key follows "Api-Key ", so only the key's trailing
 * spaces, tabs, CRs and LFs are dropped: a key pasted with a trailing newline
 * keeps working, a leading line break sits inside the value and is refused.
 */
export function unsendableKeyPosition(key: string): number | undefined {
  let position = 0;
  for (const char of key.replace(/[\t\n\r ]+$/, "")) {
    position++;
    const code = char.codePointAt(0) ?? 0;
    if (code > 0xff || (code < 0x20 && code !== 0x09) || code === 0x7f) return position;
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
 * A key that cannot be sent at all (see unsendableKeyPosition) is a ConfigError
 * with reason `invalid_api_key`: index.ts starts degraded and every tool call
 * answers with this message. The message names the position only: it reaches
 * stderr and the MCP instructions, and the character itself is part of the key.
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
  const position = token === undefined ? undefined : unsendableKeyPosition(token);
  if (position !== undefined) {
    throw new ConfigError(
      `WORDSTAT_API_KEY: символ на позиции ${position} нельзя передать в HTTP-заголовке Authorization ` +
        "(символ не из Latin-1, например кириллица, или управляющий символ вроде переноса строки), а в настоящем " +
        "API-ключе Yandex Cloud таких символов нет. Похоже, вместо ключа вставлен текст-заглушка или " +
        "ключ скопирован с лишними символами. Это не сбой сети — повторный вызов не поможет: впишите " +
        "ключ в WORDSTAT_API_KEY в конфигурации MCP-клиента и перезапустите сервер.",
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
