import http from "node:http";
import worker from "../src/index.js";

/* ---------------------------------------------------------------- 假 KV */

function fakeKv() {
  const store = new Map();
  return {
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, value);
    },
    async delete(key) {
      store.delete(key);
    },
    _store: store,
  };
}

/* ---------------------------------------------------------------- 假绑定 */

function fakeAICompat(text = "兼容你好") {
  return {
    async run(model, opts) {
      if (!opts.stream) return { choices: [{ message: { content: text } }] };
      const encoder = new TextEncoder();
      return new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text.slice(0, 2) } }] })}\n\n`));
          setTimeout(() => {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text.slice(2) } }] })}\n\n`));
            controller.close();
          }, 30);
        },
      });
    },
  };
}

function fakeAI(text = "绑定你好") {
  return {
    async run(model, opts) {
      if (model.includes("bad")) throw new Error("model deprecated");
      if (!opts.stream) return { response: text };
      const encoder = new TextEncoder();
      return new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ response: text.slice(0, 2) })}\n\n`));
          setTimeout(() => {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ response: text.slice(2) })}\n\n`));
            controller.close();
          }, 30);
        },
      });
    },
  };
}

const fakeAssets = {
  async fetch() {
    return new Response("<html>assets ok</html>", { headers: { "content-type": "text/html" } });
  },
};

const req = (path, init = {}) => new Request(`http://localhost${path}`, init);
const postJson = (path, body) =>
  req(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/* ---------------------------------------------------------------- 断言 */

let pass = 0;
let fail = 0;
const check = (name, cond, extra = "") => {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.log(`  ✗ ${name} ${extra}`);
  }
};

/** 读取归一化 SSE：{ delta, think, done } */
async function readSse(res) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  let think = "";
  let sawDone = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let nl;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]") {
        sawDone = true;
        continue;
      }
      try {
        const o = JSON.parse(payload);
        if (o.delta) text += o.delta;
        if (o.think) think += o.think;
      } catch {
        /* ignore */
      }
    }
  }

  return { text, think, sawDone };
}

/* ---------------------------------------------------------------- 假上游 */

const upstream = http.createServer((request, response) => {
  let body = "";
  request.on("data", (c) => (body += c));
  request.on("end", () => {
    let parsed = {};
    try {
      parsed = JSON.parse(body || "{}");
    } catch {
      /* ignore */
    }

    if (!(request.headers.authorization || "").startsWith("Bearer ")) {
      response.writeHead(401, { "content-type": "application/json" });
      return response.end(JSON.stringify({ success: false, errors: [{ message: "no auth" }] }));
    }

    // 模型目录
    if (request.url.includes("/ai/models/search")) {
      response.writeHead(200, { "content-type": "application/json" });
      return response.end(
        JSON.stringify({
          success: true,
          result: [
            { name: "@cf/zai-org/glm-4.7-flash", task: { name: "Text Generation" }, description: "中文" },
            { name: "@cf/meta/llama-4-scout-17b-16e-instruct", task: { name: "Text Generation" }, description: "通用" },
          ],
        }),
      );
    }

    // 已弃用模型
    if (String(parsed.model || "").includes("bad")) {
      response.writeHead(404, { "content-type": "application/json" });
      return response.end(
        JSON.stringify({ success: false, errors: [{ message: "Model has been deprecated" }] }),
      );
    }

    // 流式
    if (parsed.stream) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (obj) => `data: ${JSON.stringify({ choices: [{ delta: obj }] })}\n\n`;
      response.write(chunk({ reasoning_content: "想一想，" }));
      setTimeout(() => {
        response.write(chunk({ reasoning_content: "再想一想。" }));
        response.write(chunk({ content: "你好" }));
        setTimeout(() => {
          response.write(chunk({ content: "，世界" }));
          response.write("data: [DONE]\n\n");
          response.end();
        }, 30);
      }, 30);
      return;
    }

    // 非流式
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        choices: [{ message: { content: "你好，世界", reasoning_content: "内部思考" } }],
      }),
    );
  });
});

await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
const API_BASE = `http://127.0.0.1:${upstream.address().port}`;

/* ---------------------------------------------------------------- 用例 */

console.log("\n[1] 未配置");
{
  const env = { ASSETS: fakeAssets };
  const s = await (await worker.fetch(req("/api/status"), env)).json();
  check("mode = none", s.mode === "none", JSON.stringify(s));
  check("ai = false / apiBound = false", s.ai === false && s.apiBound === false);

  const chat = await worker.fetch(postJson("/api/chat", { messages: [{ role: "user", content: "hi" }] }), env);
  const b = await chat.json();
  check("聊天返回 400", chat.status === 400, String(chat.status));
  check("文案正确", b.error === "未填写 API 或未绑定 AI 调用", JSON.stringify(b));

  const lib = await worker.fetch(req("/api/library"), env);
  check("无 KV 时模型库 400", lib.status === 400, String(lib.status));

  const search = await worker.fetch(req("/api/models/search"), env);
  check("未配置时拉模型 400", search.status === 400, String(search.status));

  const save = await worker.fetch(postJson("/api/settings", { mode: "api", apiToken: "t", accountId: "a" }), env);
  check("无 KV 保存被拒", save.status === 400, String(save.status));
}

console.log("\n[2] 接 API 模式");
{
  const kv = fakeKv();
  const env = { ASSETS: fakeAssets, KV: kv };

  const save = await worker.fetch(
    postJson("/api/settings", { mode: "api", apiToken: "tok", accountId: "470dba590087dfc313230e0273248c6e", apiBase: API_BASE, model: "@cf/zai-org/glm-4.7-flash" }),
    env,
  );
  const saved = await save.json();
  check("保存成功", save.ok && saved.ok === true, JSON.stringify(saved));

  const s = await (await worker.fetch(req("/api/status"), env)).json();
  check("mode = api", s.mode === "api", JSON.stringify(s));
  check("apiBound = true", s.apiBound === true);
  check("accountId 已打码", s.accountId.includes("…"), s.accountId);

  // 流式：思考 + 正文
  const chat = await worker.fetch(postJson("/api/chat", { messages: [{ role: "user", content: "你好" }] }), env);
  check("SSE 头正确", chat.headers.get("content-type").includes("text/event-stream"));
  const { text, think, sawDone } = await readSse(chat);
  check("正文 = 你好，世界", text === "你好，世界", `得到:${text}`);
  check("思考流单独输出", think === "想一想，再想一想。", `得到:${think}`);
  check("有 [DONE]", sawDone === true);

  // 非流式
  const chat2 = await worker.fetch(
    postJson("/api/chat", { messages: [{ role: "user", content: "hi" }], stream: false }),
    env,
  );
  const j2 = await chat2.json();
  check("非流式正文", j2.text === "你好，世界", JSON.stringify(j2));

  // 模型库
  const add = await worker.fetch(postJson("/api/library", { id: "@cf/zai-org/glm-4.7-flash", label: "GLM 4.7 Flash" }), env);
  const added = await add.json();
  check("添加模型", add.ok && added.models.length === 1, JSON.stringify(added));

  const dup = await worker.fetch(postJson("/api/library", { id: "@cf/zai-org/glm-4.7-flash" }), env);
  check("重复添加不重复存储", (await dup.json()).models.length === 1);

  const list = await (await worker.fetch(req("/api/library"), env)).json();
  check("模型库读到 1 条", list.models.length === 1);

  const del = await worker.fetch(req("/api/library?id=%40cf%2Fzai-org%2Fglm-4.7-flash", { method: "DELETE" }), env);
  const deleted = await del.json();
  check("移除模型", deleted.models.length === 0, JSON.stringify(deleted));

  // 模型目录
  const search = await (await worker.fetch(req("/api/models/search?task=Text%20Generation"), env)).json();
  check("目录来源 = api", search.source === "api", JSON.stringify(search).slice(0, 80));
  check("目录 2 条", search.models.length === 2, String(search.models.length));

  // 测试模型
  const okTest = await worker.fetch(postJson("/api/test", { model: "@cf/zai-org/glm-4.7-flash" }), env);
  const okBody = await okTest.json();
  check("可用模型测试通过", okBody.ok === true, JSON.stringify(okBody));
  check("测试带耗时", typeof okBody.ms === "number");

  const badTest = await worker.fetch(postJson("/api/test", { model: "@cf/xx/bad-model" }), env);
  const badBody = await badTest.json();
  check("弃用模型测试失败", badBody.ok === false, JSON.stringify(badBody));
  check("失败原因透传", String(badBody.error).includes("deprecated"), badBody.error);
}

console.log("\n[3] 直接绑定模式（小写 kv / ai）");
{
  const env = { ASSETS: fakeAssets, kv: fakeKv(), ai: fakeAI("绑定你好") };

  const save = await worker.fetch(postJson("/api/settings", { mode: "binding", model: "@cf/meta/llama-4-scout-17b-16e-instruct" }), env);
  check("binding 保存成功", save.ok === true);

  const s = await (await worker.fetch(req("/api/status"), env)).json();
  check("mode = binding", s.mode === "binding", JSON.stringify(s));
  check("识别小写 kv / ai", s.kv === true && s.ai === true);
  check("apiBound = false", s.apiBound === false);

  const chat = await worker.fetch(postJson("/api/chat", { messages: [{ role: "user", content: "hi" }] }), env);
  const { text } = await readSse(chat);
  check("绑定流式正文", text === "绑定你好", `得到:${text}`);

  const search = await (await worker.fetch(req("/api/models/search"), env)).json();
  check("绑定模式回落内置目录", search.source === "binding" && search.models.length > 3, JSON.stringify(search).slice(0, 60));

  const t = await (await worker.fetch(postJson("/api/test", { model: "@cf/meta/llama-4-scout-17b-16e-instruct" }), env)).json();
  check("绑定测试可用", t.ok === true, JSON.stringify(t));

  const tb = await (await worker.fetch(postJson("/api/test", { model: "@cf/xx/bad-model" }), env)).json();
  check("绑定测试失败透传", tb.ok === false, JSON.stringify(tb));
}

console.log("\n[4] 绑定缺失的拒绝");
{
  const env = { ASSETS: fakeAssets, KV: fakeKv() };
  const save = await worker.fetch(postJson("/api/settings", { mode: "binding" }), env);
  const body = await save.json();
  check("无 AI 时 binding 保存被拒", save.status === 400);
  check("提示未绑定 AI", String(body.error).includes("未绑定 AI"), JSON.stringify(body));
}

console.log("\n[5] 同时存在时绑定优先");
{
  const env = { ASSETS: fakeAssets, KV: fakeKv(), AI: fakeAI("来自绑定") };
  await worker.fetch(postJson("/api/settings", { mode: "api", apiToken: "t", accountId: "a", apiBase: API_BASE }), env);
  const chat = await worker.fetch(postJson("/api/chat", { messages: [{ role: "user", content: "x" }] }), env);
  const { text } = await readSse(chat);
  check("绑定优先", text === "来自绑定", `得到:${text}`);

  const s = await (await worker.fetch(req("/api/status"), env)).json();
  check("状态 mode = binding", s.mode === "binding", JSON.stringify(s));
}

console.log("\n[5b] OpenAI 兼容返回格式（新版模型）");
{
  const env = { ASSETS: fakeAssets, KV: fakeKv(), AI: fakeAICompat("兼容你好") };
  const chat = await worker.fetch(postJson("/api/chat", { messages: [{ role: "user", content: "x" }] }), env);
  const { text } = await readSse(chat);
  check("流式兼容解析", text === "兼容你好", `得到:${text}`);

  const plain = await (await worker.fetch(postJson("/api/chat", { messages: [{ role: "user", content: "x" }], stream: false }), env)).json();
  check("非流式兼容解析", plain.text === "兼容你好", JSON.stringify(plain));
}

console.log("\n[6] 清除配置 / 静态资源 / 404");
{
  const env = { ASSETS: fakeAssets, KV: fakeKv() };
  await worker.fetch(postJson("/api/settings", { mode: "api", apiToken: "t", accountId: "a" }), env);

  const d = await (await worker.fetch(new Request("http://localhost/api/settings", { method: "DELETE" }), env)).json();
  check("DELETE 配置", d.ok === true);

  const s = await (await worker.fetch(req("/api/status"), env)).json();
  check("清除后 mode = none", s.mode === "none", JSON.stringify(s));

  const html = await (await worker.fetch(req("/"), env)).text();
  check("静态资源透传", html.includes("assets ok"));

  const miss = await worker.fetch(req("/api/unknown"), env);
  check("未知 API 404", miss.status === 404, String(miss.status));
}

upstream.close();

console.log(`\n结果：${pass} 通过，${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
