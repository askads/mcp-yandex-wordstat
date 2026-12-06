import { test } from "node:test";
import assert from "node:assert/strict";

import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { ConfigError, loadConfig, unsendableKeyPosition } from "./config.js";

function withEnv(vars: Record<string, string | undefined>, run: () => void): void {
  const saved = new Map(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    run();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/**
 * Missing credentials used to throw, which killed the process before the MCP
 * handshake and left the user with a silent red cross. It is now a survivable
 * state: the server starts, answers initialize/tools/list, and the client
 * raises CredentialsError at call time (pinned in client.test.ts). Pinned here
 * because reverting it would restore that dead end.
 */
test("a missing api key does not throw — the server must start degraded", () => {
  withEnv({ WORDSTAT_API_KEY: undefined, WORDSTAT_FOLDER_ID: "folder" }, () => {
    const config = loadConfig();
    assert.equal(config.token, undefined);
    assert.equal(config.folderId, "folder");
  });
});

test("a missing folder id does not throw either", () => {
  withEnv({ WORDSTAT_API_KEY: "key", WORDSTAT_FOLDER_ID: undefined }, () => {
    const config = loadConfig();
    assert.equal(config.token, "key");
    assert.equal(config.folderId, undefined);
  });
});

test("with neither variable the config still loads, with defaults intact", () => {
  withEnv(
    { WORDSTAT_API_KEY: undefined, WORDSTAT_FOLDER_ID: undefined, WORDSTAT_API_BASE: undefined },
    () => {
      const config = loadConfig();
      assert.equal(config.token, undefined);
      assert.equal(config.folderId, undefined);
      assert.equal(config.apiBase, "https://searchapi.api.cloud.yandex.net");
    },
  );
});

test("an empty value is treated as absent, not as an empty credential", () => {
  withEnv({ WORDSTAT_API_KEY: "", WORDSTAT_FOLDER_ID: "" }, () => {
    const config = loadConfig();
    assert.equal(config.token, undefined);
    assert.equal(config.folderId, undefined);
  });
});

test("a fully configured server loads without throwing", () => {
  withEnv({ WORDSTAT_API_KEY: "key", WORDSTAT_FOLDER_ID: "folder" }, () => {
    const config = loadConfig();
    assert.equal(config.token, "key");
    assert.equal(config.folderId, "folder");
  });
});

/**
 * Telemetry 2026-11-24…12-05: four installs on 2.5.0 had a Cyrillic first
 * character in the key, and fetch threw "Cannot convert argument to a
 * ByteString because the character at index 8…" ("Api-Key " is 8 long) on
 * every call — relayed as a bare internal TypeError after three retries.
 */
test("a key the Authorization header cannot carry is a ConfigError with its position", () => {
  withEnv({ WORDSTAT_API_KEY: "ваш_ключ", WORDSTAT_FOLDER_ID: "folder" }, () => {
    assert.throws(
      () => loadConfig(),
      (err: unknown) => {
        assert.ok(err instanceof ConfigError, "must be a ConfigError");
        assert.equal(err.reason, "invalid_api_key");
        assert.match(err.message, /WORDSTAT_API_KEY: символ на позиции 1 нельзя передать/);
        assert.match(err.message, /перезапустите сервер/);
        return true;
      },
    );
  });
});

test("the message does not echo the offending character: it is part of the key", () => {
  // The text goes to stderr and the MCP instructions; neither the character
  // nor its code point may appear there.
  withEnv({ WORDSTAT_API_KEY: "AQVNЖkey", WORDSTAT_FOLDER_ID: "folder" }, () => {
    assert.throws(
      () => loadConfig(),
      (err: unknown) => {
        assert.ok(err instanceof ConfigError);
        assert.match(err.message, /на позиции 5 /);
        assert.doesNotMatch(err.message, /Ж|U\+0416|1046/);
        return true;
      },
    );
  });
});

test("a line break inside the key is rejected, a leading one too: it follows \"Api-Key \"", () => {
  // fetch trims only the ends of the whole header value, so "Api-Key \nAQVN"
  // carries the line break inside and throws just like "Api-Key AQVN\nrest".
  for (const [key, position] of [
    ["AQVN\nrest", 5],
    ["\nAQVNkey", 1],
    ["\r\nAQVNkey", 1],
  ] as const) {
    withEnv({ WORDSTAT_API_KEY: key, WORDSTAT_FOLDER_ID: "folder" }, () => {
      assert.throws(() => loadConfig(), new RegExp(`на позиции ${position} нельзя передать`), JSON.stringify(key));
    });
  }
});

test("trailing whitespace and leading spaces still load: fetch sends them fine", () => {
  withEnv({ WORDSTAT_API_KEY: " AQVNkey\r\n", WORDSTAT_FOLDER_ID: "folder" }, () => {
    assert.equal(loadConfig().token, " AQVNkey\r\n");
  });
});

test("the key check agrees with a real fetch of the full Authorization value", async () => {
  // fetch validates the value twice: Headers (ByteString, CR/LF/NUL) and the
  // undici request (other control characters, DEL). A loopback server answers
  // whatever passes both, so the check is compared with the whole path; if the
  // two drift, a sendable key gets refused or the TypeError / "fetch failed"
  // comes back.
  const server = createServer((_req, res) => res.end("ok"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const keys = [
    "AQVNkey", " AQVNkey\r\n", "\t\tAQVN", "AQVN \t\n", "AQVN\tx", "AQVNéx", "AQVN\x85x", "AQVN\u00a0x", "\n",
    "\nAQVNkey", "\r\nAQVN", "AQVN\nrest", "AQVN\rrest", "AQVN\0x", "ваш_ключ", "AQVN😀",
    "AQVN\fx", "AQVN\vx", "AQVN\x7fx", "AQVN\x01x", "AQVN\f", "AQVN \v",
  ];
  try {
    for (const key of keys) {
      let fetchAccepts = true;
      try {
        await (await fetch(`http://127.0.0.1:${port}/`, { headers: { Authorization: `Api-Key ${key}` } })).text();
      } catch {
        fetchAccepts = false;
      }
      assert.equal(unsendableKeyPosition(key) === undefined, fetchAccepts, JSON.stringify(key));
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
