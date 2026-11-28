/**
 * Workers AI Chat — Cloudflare Worker
 *
 * 两种调用方式：
 *   1) 接 API  ：API Token + Account ID 存进 KV（绑定名 KV 或 kv）
 *   2) 直接绑定：env.AI / env.ai
 *
 * 模型库存在 KV（key = library），用户自行添加。
 *
 * 路由：
 *   GET    /api/status         运行状态（KV / AI 绑定、当前模式）
 *   GET    /api/library        已添加的模型
 *   POST   /api/library        添加模型 { id }
 *   DELETE /api/library        移除模型 ?id= 或 { id }
 *   GET    /api/models/search  从 Cloudflare 拉取模型目录
 *   POST   /api/test           测试某个模型能不能用
 *   POST   /api/settings       保存 API 配置
 *   DELETE /api/settings       清除 API 配置
 *   POST   /api/chat           聊天（SSE：{"delta"} 正文 / {"think"} 思考）
 *   其余                        静态资源
 */

const DEFAULT_MODEL = "@cf/qwen/qwen3.8-27b";
const DEFAULT_BASE = "https://api.cloudflare.com/client/v4";
const KV_SETTINGS = "settings";
const KV_LIBRARY = "library";

/** 兜底目录（无法从 Cloudflare 拉取时使用） */
const FALLBACK_CATALOG = [
  { id: "@cf/zai-org/glm-4.7-flash", label: "GLM 4.7 Flash", task: "Text Generation", note: "中文强，带思考块，响应快" },
  { id: "@cf/qwen/qwen3.8-27b", label: "Qwen 3.8 27B", task: "Text Generation", note: "中文均衡，默认模型" },
  { id: "@cf/openai/gpt-oss-120b", label: "GPT-OSS 120B", task: "Text Generation", note: "推理强，带思考，额度消耗高" },
  { id: "@cf/openai/gpt-oss-20b", label: "GPT-OSS 20B", task: "Text Generation", note: "轻量推理版" },
  { id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", label: "Llama 3.3 70B", task: "Text Generation", note: "英文强，速度快" },
  { id: "@cf/ibm-granite/granite-4.0-h-micro", label: "Granite 4 Micro", task: "Text Generation", note: "最省额度，适合长对话" },
  { id: "@cf/mistralai/mistral-small-3.1-24b-instruct", label: "Mistral Small 3.1", task: "Text Generation", note: "通用多语言，支持图像输入" },
  { id: "@cf/meta/llama-4-scout-17b-16e-instruct", label: "Llama 4 Scout", task: "Text Generation", note: "多模态 MoE，均衡" },
  { id: "@cf/google/gemma-4-26b-a4b-it", label: "Gemma 4 26B", task: "Text Generation", note: "多语言；实测偶发空回复" },
  { id: "@cf/aisingapore/gemma-sea-lion-v4-27b-it", label: "SEA-LION v4 27B", task: "Text Generation", note: "东南亚语种优化" },
  { id: "@cf/utter-project/eurollm-9b-it", label: "EuroLLM 9B", task: "Text Generation", note: "欧洲语种优化" },
  { id: "@cf/swiss-ai/apertus-v1.5-8b", label: "Apertus 1.5 8B", task: "Text Generation", note: "多语言小模型" },
  { id: "@cf/qwen/qwen2.5-coder-32b-instruct", label: "Qwen2.5 Coder 32B", task: "Text Generation", note: "编程专用" },
  { id: "@cf/mistral/mistral-7b-instruct-v0.2-lora", label: "Mistral 7B LoRA", task: "Text Generation", note: "LoRA 基座，需自备适配器" },
  { id: "@cf/meta/llama-guard-3-8b", label: "Llama Guard 3 8B", task: "Text Generation", note: "内容安全分类模型，不适合聊天" },
  { id: "@cf/meta/llama-3.2-11b-vision-instruct", label: "Llama 3.2 11B Vision", task: "Text Generation", note: "图像理解，需带图片输入" },
  { id: "@cf/zai-org/glm-5.3", label: "GLM 5.3", task: "Text Generation", note: "旗舰编程模型，需付费档" },
  { id: "@cf/deepseek-ai/deepseek-v4.1-flash-1017", label: "DeepSeek V4.1 Flash", task: "Text Generation", note: "MoE 多模态，需付费档" },
  { id: "@cf/thinkingmachines/inkling-2-small", label: "Inkling 2 Small", task: "Text Generation", note: "多模态 MoE，需付费档" },
  { id: "@cf/daily-co/phonellm-mini-alpha-2", label: "PhoneLLM Mini", task: "Text Generation", note: "语音代理场景专用" },
  { id: "@cf/cloudflare/clairic", label: "Clairic", task: "Text Generation", note: "结构化数值决策模型" },
  { id: "@cf/cloudflare/clairic-flash", label: "Clairic Flash", task: "Text Generation", note: "结构化数值决策，快速版" },
  { id: "@cf/cloudflare/clef", label: "Clef 27B", task: "Text Generation", note: "多模态结构化问答" },
  { id: "@cf/cloudflare/clef-flash", label: "Clef Flash 9B", task: "Text Generation", note: "结构化问答，快速版" },
  { id: "@cf/cloudflare/clef-omni", label: "Clef Omni", task: "Text Generation", note: "多模态结构化问答 30B" },
];

/* ------------------------------------------------------------------ 工具 */

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const kvOf = (env) => env.KV || env.kv || null;
const aiOf = (env) => env.AI || env.ai || null;

async function readJsonKv(env, key, fallback) {
  const kv = kvOf(env);
  if (!kv) return fallback;
  try {
    const raw = await kv.get(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

async function writeJsonKv(env, key, value) {
  const kv = kvOf(env);
  await kv.put(key, JSON.stringify(value));
}

const readSettings = (env) => readJsonKv(env, KV_SETTINGS, null);

const hasApiConfig = (s) => Boolean(s && s.apiToken && s.accountId);

function apiBaseOf(settings) {
  return String(settings?.apiBase || DEFAULT_BASE).replace(/\/+$/, "");
}

/* ------------------------------------------------------- SSE 归一化输出 */

const sseHeaders = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-store, no-transform",
  "x-accel-buffering": "no",
};

/**
 * 上游 SSE → 统一格式：
 *   data: {"delta":"正文片段"}
 *   data: {"think":"思考片段"}
 *   data: [DONE]
 *
 * extract(obj) 返回 { delta, think }，没有内容时返回空对象。
 */
function normalizeStream(source, extract) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  return new ReadableStream({
    async start(controller) {
      const send = (obj) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
      const done = () => controller.enqueue(encoder.encode("data: [DONE]\n\n"));

      const emit = (payload) => {
        const piece = extract(payload) || {};
        if (piece.think) send({ think: piece.think });
        if (piece.delta) send({ delta: piece.delta });
      };

      try {
        const reader = source.getReader();
        let buffer = "";

        while (true) {
          const { done: finished, value } = await reader.read();
          if (finished) break;

          buffer += decoder.decode(value, { stream: true });

          let nl;
          while ((nl = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);

            if (!line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === "[DONE]") continue;

            let obj;
            try {
              obj = JSON.parse(payload);
            } catch {
              continue;
            }
            emit(obj);
          }
        }

        const tail = buffer.trim();
        if (tail.startsWith("data:")) {
          try {
            emit(JSON.parse(tail.slice(5).trim()));
          } catch {
            /* ignore */
          }
        }

        done();
      } catch (err) {
        send({ error: String(err && err.message ? err.message : err) });
        done();
      } finally {
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }
    },
  });
}

/** OpenAI 兼容格式：choices[0].delta.{content, reasoning_content, reasoning} */
function extractOpenAI(o) {
  const d = o?.choices?.[0]?.delta || {};
  const piece = {};
  if (d.content) piece.delta = d.content;
  const think = d.reasoning_content || d.reasoning;
  if (think) piece.think = think;
  return piece;
}

/** Workers AI binding 格式：老模型 { response: "..." }，新模型 OpenAI 兼容 { choices[0].delta } */
function extractBinding(o) {
  const viaOpenAI = extractOpenAI(o);
  if (viaOpenAI.delta || viaOpenAI.think) return viaOpenAI;
  return o?.response ? { delta: o.response } : {};
}

/** 非流式结果取文本：兼容 string / { response } / OpenAI 兼容 { choices[0].message } */
function textOfResult(result) {
  if (typeof result === "string") return result;
  if (!result) return "";
  if (result.response) return result.response;
  const msg = result?.choices?.[0]?.message || {};
  return msg.content || msg.reasoning_content || msg.reasoning || "";
}

/* ---------------------------------------------------------------- 聊天 */

async function handleChat(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "请求体不是合法 JSON" }, 400);
  }

  const messages = body?.messages;
  if (!Array.isArray(messages) || messages.length === 0) {
    return json({ error: "缺少 messages" }, 400);
  }

  const settings = (await readSettings(env)) || {};
  const model = body.model || settings.model || DEFAULT_MODEL;
  const stream = body.stream !== false;

  const ai = aiOf(env);
  const viaApi = hasApiConfig(settings);

  if (!viaApi && !ai) return json({ error: "未填写 API 或未绑定 AI 调用" }, 400);

  // 1) 优先走 Workers AI 绑定
  let bindError = null;
  if (ai) {
    let result;
    try {
      result = await ai.run(model, { messages, stream });
    } catch (err) {
      bindError = err;
    }

    if (!bindError) {
      if (!stream) {
        const text = textOfResult(result);
        if (!text) return json({ error: "模型没有返回内容" }, 502);
        return json({ text });
      }
      return new Response(normalizeStream(result, extractBinding), { headers: sseHeaders });
    }

    // 绑定失败：没配 API 直接报错，配了才降级走 API
    if (!viaApi) return json({ error: `调用绑定失败：${bindError.message}` }, 502);
  }

  // 2) 绑定不可用（或调用失败）时走 API
  if (viaApi) {
    const endpoint = `${apiBaseOf(settings)}/accounts/${encodeURIComponent(settings.accountId)}/ai/v1/chat/completions`;

    let upstream;
    try {
      upstream = await fetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${settings.apiToken}`,
        },
        body: JSON.stringify({ model, messages, stream }),
      });
    } catch (err) {
      return json({ error: `无法连接上游：${err.message}` }, 502);
    }

    if (!upstream.ok) {
      const text = await upstream.text().catch(() => "");
      return json({ error: `上游返回 ${upstream.status}：${text.slice(0, 300)}` }, 502);
    }

    if (!stream) {
      const data = await upstream.json().catch(() => null);
      const msg = data?.choices?.[0]?.message || {};
      const text = msg.content || msg.reasoning_content || msg.reasoning || "";
      if (!text) {
        const err = data?.errors?.[0]?.message;
        return json({ error: err || "模型没有返回内容" }, 502);
      }
      return json({ text });
    }

    return new Response(normalizeStream(upstream.body, extractOpenAI), { headers: sseHeaders });
  }

  return json({ error: "没有可用的调用通道" }, 500);
}

/* ---------------------------------------------------------------- 状态 */

const mask = (s) => (s.length <= 8 ? s : `${s.slice(0, 4)}…${s.slice(-4)}`);

async function handleStatus(env) {
  const settings = (await readSettings(env)) || {};
  const kv = Boolean(kvOf(env));
  const ai = Boolean(aiOf(env));
  const apiBound = hasApiConfig(settings);
  const library = await readJsonKv(env, KV_LIBRARY, []);

  let mode = "none";
  if (ai) mode = "binding";
  else if (apiBound) mode = "api";

  return json({
    kv,
    ai,
    apiBound,
    hasApi: apiBound, // 兼容旧字段
    mode,
    model: settings.model || "",
    accountId: settings.accountId ? mask(settings.accountId) : "",
    apiBase: settings.apiBase || "",
    libraryCount: Array.isArray(library) ? library.length : 0,
  });
}

/* ---------------------------------------------------------------- 模型库 */

async function handleLibrary(request, env, url) {
  const kv = kvOf(env);
  if (!kv) return json({ error: "未绑定 KV，模型列表无法保存" }, 400);

  const library = await readJsonKv(env, KV_LIBRARY, []);
  const method = request.method.toUpperCase();

  if (method === "GET") return json({ models: library });

  if (method === "POST") {
    const body = await request.json().catch(() => ({}));
    const id = String(body.id || "").trim();
    if (!id) return json({ error: "缺少模型 ID" }, 400);

    if (library.some((m) => m.id === id)) return json({ ok: true, models: library });

    const model = { id, label: String(body.label || id), task: String(body.task || "Text Generation"), addedAt: Date.now() };
    library.push(model);
    await writeJsonKv(env, KV_LIBRARY, library);
    return json({ ok: true, models: library });
  }

  if (method === "DELETE") {
    let id = url.searchParams.get("id") || "";
    if (!id) {
      const body = await request.json().catch(() => ({}));
      id = String(body.id || "");
    }
    const next = library.filter((m) => m.id !== id);
    await writeJsonKv(env, KV_LIBRARY, next);
    return json({ ok: true, models: next });
  }

  return json({ error: "Method Not Allowed" }, 405);
}

async function handleModelSearch(request, env, url) {
  const settings = (await readSettings(env)) || {};
  const ai = Boolean(aiOf(env));
  const viaApi = hasApiConfig(settings);

  if (viaApi) {
    const base = apiBaseOf(settings);
    const qs = new URLSearchParams({ per_page: "100", hide_experimental: "true" });
    const task = url.searchParams.get("task");
    if (task) qs.set("task", task);
    const search = url.searchParams.get("q");
    if (search) qs.set("search", search);

    try {
      const r = await fetch(`${base}/accounts/${encodeURIComponent(settings.accountId)}/ai/models/search?${qs}`, {
        headers: { authorization: `Bearer ${settings.apiToken}` },
      });
      const data = await r.json().catch(() => null);
      if (!r.ok || data?.success === false) {
        return json(
          { error: data?.errors?.[0]?.message || `拉取模型失败：HTTP ${r.status}`, models: [] },
          502,
        );
      }

      const models = (data?.result || [])
        .map((m) => ({ id: m.name, label: m.name, task: m.task?.name || "", note: m.description || "" }))
        .filter((m) => m.id);
      return json({ source: "api", models });
    } catch (err) {
      return json({ error: `拉取模型失败：${err.message}`, models: [] }, 502);
    }
  }

  if (ai) return json({ source: "binding", models: FALLBACK_CATALOG });

  return json({ error: "未填写 API 或未绑定 AI 调用", models: [] }, 400);
}

/* ---------------------------------------------------------------- 测试模型 */

async function handleTest(request, env) {
  const body = await request.json().catch(() => ({}));
  const model = String(body.model || "").trim();
  if (!model) return json({ ok: false, error: "缺少模型 ID" }, 400);

  const settings = (await readSettings(env)) || {};
  const viaApi = hasApiConfig(settings);
  const ai = aiOf(env);

  if (!viaApi && !ai) return json({ ok: false, error: "未填写 API 或未绑定 AI 调用" }, 400);

  const started = Date.now();
  const probe = [{ role: "user", content: "只回复两个字：可用" }];

  try {
    let text = "";

    if (viaApi) {
      const r = await fetch(`${apiBaseOf(settings)}/accounts/${encodeURIComponent(settings.accountId)}/ai/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${settings.apiToken}` },
        body: JSON.stringify({ model, messages: probe, max_tokens: 96 }),
      });
      const data = await r.json().catch(() => null);

      if (!r.ok || data?.success === false) {
        const msg = data?.errors?.[0]?.message || `HTTP ${r.status}`;
        return json({ ok: false, model, ms: Date.now() - started, error: msg });
      }

      const m = data?.choices?.[0]?.message || {};
      text = m.content || m.reasoning_content || m.reasoning || "";
    } else {
      const res = await ai.run(model, { messages: probe, max_tokens: 96 });
      text = typeof res === "string" ? res : res?.response || "";
    }

    const ms = Date.now() - started;
    if (!text) return json({ ok: false, model, ms, error: "模型没有返回内容" });

    return json({ ok: true, model, ms, sample: String(text).slice(0, 120) });
  } catch (err) {
    return json({ ok: false, model, ms: Date.now() - started, error: err.message });
  }
}

/* ---------------------------------------------------------------- 配置 */

async function handleSaveSettings(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "请求体不是合法 JSON" }, 400);
  }

  const kv = kvOf(env);
  if (!kv) {
    return json({ error: "未绑定 KV，无法保存 API 配置（请创建 KV 命名空间并绑定为 KV 或 kv）" }, 400);
  }

  const existing = (await readSettings(env)) || {};
  const mode = body.mode === "binding" ? "binding" : "api";

  const next = {
    mode,
    model: String(body.model || existing.model || DEFAULT_MODEL),
    apiToken: String(body.apiToken || "").trim() || existing.apiToken || "",
    accountId: String(body.accountId || "").trim() || existing.accountId || "",
    apiBase: String(body.apiBase || "").trim(),
  };

  if (mode === "api" && (!next.apiToken || !next.accountId)) {
    return json({ error: "未填写 API 或未绑定 AI 调用" }, 400);
  }

  if (mode === "binding" && !aiOf(env)) {
    return json({ error: "未绑定 AI：请在 wrangler.toml 添加 [ai] binding = \"AI\"" }, 400);
  }

  await writeJsonKv(env, KV_SETTINGS, next);
  return json({ ok: true, mode: next.mode, model: next.model });
}

async function handleClearSettings(env) {
  const kv = kvOf(env);
  if (!kv) return json({ error: "未绑定 KV" }, 400);
  await kv.delete(KV_SETTINGS);
  return json({ ok: true });
}

/** 只改默认模型，保留其余配置（聊天框切换模型时用） */
async function handleSetModel(request, env) {
  const kv = kvOf(env);
  if (!kv) return json({ error: "未绑定 KV，模型选择无法同步" }, 400);

  const body = await request.json().catch(() => ({}));
  const model = String(body.model || "").trim();
  if (!model) return json({ error: "缺少 model" }, 400);

  const existing = (await readSettings(env)) || {};
  const next = { ...existing, model };
  if (!next.mode) next.mode = aiOf(env) ? "binding" : "api";

  await writeJsonKv(env, KV_SETTINGS, next);
  return json({ ok: true, model });
}

/* ---------------------------------------------------------------- 入口 */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();

    if (url.pathname.startsWith("/api/")) {
      switch (`${method} ${url.pathname}`) {
        case "GET /api/status":
          return handleStatus(env);
        case "GET /api/library":
        case "POST /api/library":
        case "DELETE /api/library":
          return handleLibrary(request, env, url);
        case "GET /api/models/search":
          return handleModelSearch(request, env, url);
        case "POST /api/test":
          return handleTest(request, env);
        case "POST /api/settings":
          return handleSaveSettings(request, env);
        case "POST /api/model":
          return handleSetModel(request, env);
        case "DELETE /api/settings":
          return handleClearSettings(env);
        case "POST /api/chat":
          return handleChat(request, env);
        default:
          return json({ error: "Not Found" }, 404);
      }
    }

    if (env.ASSETS) return env.ASSETS.fetch(request);

    return new Response("静态资源未绑定：请在 wrangler.toml 中配置 [assets]", { status: 500 });
  },
};
