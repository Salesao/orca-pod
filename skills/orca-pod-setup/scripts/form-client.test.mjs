import assert from "node:assert/strict";
import { test } from "node:test";
import { MESSAGES, t } from "./form/i18n.mjs";

// form/form.js is a browser module. Here it boots against a minimal fake DOM and a fake fetch, to check
// what the page shows on load and after generation. Each case imports a fresh module instance (the query string).
// Store rendered values and handlers. Unused methods and properties can be stubs.
const node = () => {
  const store = {
    textContent: "", value: "", dataset: {}, listeners: {},
    addEventListener(event, handler) { store.listeners[event] = handler; },
    replaceChildren(...children) { store.children = children; },
    append(child) { (store.children ??= []).push(child); },
  };
  return new Proxy(function stub() {}, {
    get: (_, key) => (typeof key === "symbol" ? undefined : key in store ? store[key] : node()),
    set: (_, key, value) => { store[key] = value; return true; },
    apply: () => node(),
  });
};

async function bootPage({ languages, response, generate }) {
  const elements = {};
  const globals = {
    location: { search: "?t=test-token" },
    document: {
      readyState: "complete",
      documentElement: {},
      getElementById: (id) => (elements[id] ??= node()),
      querySelectorAll: () => [],
      createElement: () => node(),
      createElementNS: () => node(),
      addEventListener() {},
    },
    navigator: { languages, language: languages[0] },
    scrollTo() {},
    fetch: async (url, init) => init.method === "POST" ? generate(JSON.parse(init.body)) : response,
  };
  globals.window = globals;
  const saved = {};
  for (const [name, value] of Object.entries(globals)) {
    saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  try {
    await import("./form/form.js?case=" + Math.random());
    for (let waited = 0; !elements.loading?.textContent && !elements["submit-btn"].listeners.click && waited < 2000; waited += 10) await new Promise((resolve) => setTimeout(resolve, 10));
    if (!generate) return elements.loading.textContent;
    assert.ok(elements["submit-btn"].listeners.click, elements.loading?.textContent);
    await elements["submit-btn"].listeners.click();
    assert.equal(elements["done-screen"].hidden, false);
    return elements;
  } finally {
    for (const [name, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
}

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test("form.js boot: 409 from /data (the form has already finished) shows the localized text, not the server text", async () => {
  const shown = await bootPage({ languages: ["en-US"], response: reply(409, { error: "server text" }) });
  assert.equal(shown, t("en", "error.load", { message: "The form is already finished" }));
  assert.ok(!shown.includes("server text"), shown);
});

test("form.js boot: 409 from /data in the Russian UI shows the Russian text", async () => {
  const shown = await bootPage({ languages: ["ru-RU"], response: reply(409, { error: "server text" }) });
  assert.equal(shown, t("ru", "error.load", { message: MESSAGES.ru["error.formClosed"].replace(/\.$/, "") }));
});

test("form.js boot: any other error shows the server text, and a reply without text shows the status", async () => {
  assert.equal(await bootPage({ languages: ["en-US"], response: reply(403, { error: "Invalid session token" }) }),
    t("en", "error.load", { message: "Invalid session token" }));
  assert.equal(await bootPage({ languages: ["en-US"], response: reply(500, {}) }),
    t("en", "error.load", { message: t("en", "error.server", { status: 500 }) }));
});

async function saveMemory(language, memory) {
  const role = { present: true, model: "fake", thinking: "high" };
  const roles = { planner: role, implementer: role };
  const response = reply(200, {
    pre: { language, profiles: [{ name: "test", roles }] },
    programs: [{ id: "codex", label: "Codex", count: 1 }],
    models: [{ program: "codex", id: "fake", levels: ["high"] }],
    roleAgents: { planner: [], implementer: [] },
    memory: { mode: "basic", device: "auto", devices: [], ...memory },
  });
  return bootPage({
    languages: [language], response,
    generate: ({ memoryMode, memoryDevice }) => reply(200, { memoryMode, memoryDevice, yaml: "", path: "test" }),
  });
}

test("full setup keeps the manual migration instruction after saving the YAML", async () => {
  for (const language of ["en", "ru"]) {
    for (const status of ["MIGRATION_REQUIRED", "legacy"]) {
      const mode = status === "legacy" ? "local" : "basic";
      const elements = await saveMemory(language, { status, mode });
      assert.equal(elements["memory-action"].textContent, t(language, "memory.migrate"));
      assert.equal(elements["done-memory"].hidden, false);
      assert.equal(elements["done-memory"].textContent, t(language, "memory.migrate"));
    }
    const clean = await saveMemory(language, { status: "new" });
    assert.equal(clean["done-memory"].textContent, t(language, "memory.done", { mode: "Basic" }));
  }
});

test("full setup distinguishes saved project defaults from worktree overrides", async () => {
  const projectDefault = {
    setting: { mode: "local", preference: "auto" },
    profiles: { context: "Extended", resources: "Eco", maintenance: "Light" },
  };
  const local = {
    setting: { mode: "basic" },
    profiles: { context: "Custom", customContext: { tokens: 1234 }, resources: "Performance", maintenance: "Deep" },
  };
  const text = node => [node.textContent, ...(Array.isArray(node.children) ? node.children.map(text) : [])].join(" ");
  for (const language of ["en", "ru"]) {
    const inherited = await saveMemory(language, { projectDefault, worktreeOverride: null, mode: "local" });
    const inheritedText = text(inherited["memory-status"]);
    assert.ok(inheritedText.includes(t(language, "memory.projectDefault")));
    assert.match(inheritedText, /Local AI.*Extended.*Eco.*Light/);
    assert.ok(inheritedText.includes(t(language, "memory.inherited")));
    const overridden = await saveMemory(language, { projectDefault, worktreeOverride: local });
    const overrideText = text(overridden["memory-status"]);
    assert.ok(overrideText.includes(t(language, "memory.worktreeOverride")));
    assert.doesNotMatch(overrideText, /undefined/);
    assert.match(overrideText, /Local AI.*Extended.*Eco.*Light.*Basic.*Custom.*Performance.*Deep.*1234/);
  }
});
