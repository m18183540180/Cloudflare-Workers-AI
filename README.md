# Workers AI Chat

一个跑在 Cloudflare Worker 上的自托管聊天站，前端是纯静态页面（无框架、无构建步骤），后端用 Workers AI：

- 支持两种接入方式：**接 API**（API Token + Account ID，存 KV）或 **直接绑定**（`env.AI`）
- 模型库存在 KV，用户自己添加，可增可删
- 支持「获取模型」（从 Cloudflare 拉真实目录）、「添加模型」（手填模型 ID）、「测试模型」（点一下发测试请求）
- 流式输出，思考型模型（GLM / GPT-OSS）的 `reasoning` 会单独显示在灰色思考块里
- 聊天记录只存浏览器 `localStorage`，不上传

## 目录结构

```
cf-ai-chat/
├── wrangler.toml        # 绑定配置（KV / AI 默认注释掉，按需打开）
├── package.json
├── src/index.js         # Worker：API 路由 + SSE 归一化
├── public/
│   ├── index.html
│   ├── style.css
│   └── app.js           # 前端逻辑（对话、设置、弹窗）
└── test/run.mjs         # 本地测试（41 项断言，无需联网）
```

## 部署

```bash
npm install

# 1) 建 KV（模型库和 API 配置都要用）
npx wrangler kv namespace create KV
# 把输出的 id 填进 wrangler.toml 的 [[kv_namespaces]]

# 2) 需要直连模式就去掉 wrangler.toml 里 [ai] 的注释
#    [ai]
#    binding = "AI"

# 3) 部署
npx wrangler deploy
```

绑定名固定用 `KV` / `AI`（代码同时兼容小写 `kv` / `ai`）。

## 设置页怎么用

1. 填 **账户 ID** 和 **API**（Cloudflare API Token，需要 Workers AI 权限）
2. 看两个状态标签：
   - `绑定 Worker AI`：有没有配 `[ai]` 绑定
   - `API 绑定`：Token 与 Account ID 是否已存进 KV
3. 任一为绿色，「测试模型 / 添加模型 / 获取模型」三个按钮出现（右对齐）
4. **获取模型**：弹窗自动拉 Cloudflare 的真实模型目录，点 `+` 入库、点 `−` 出库
5. **添加模型**：直接粘一个模型 ID，例如 `@cf/zai-org/glm-4.7-flash`
6. **测试模型**：没有模型时按钮是灰的；有模型后点开弹窗，点哪个模型就发一条极短请求，返回「可用 · xxx ms」或具体错误
7. **保存配置** 写进 KV；**清除缓存** 清本机对话，勾选第二项时同时清服务器端配置与模型库

都没配置时，聊天接口直接返回：`未填写 API 或未绑定 AI 调用`。

## 默认模型

`@cf/qwen/qwen3.8-27b`（中文好、带推理）。

注意 `@cf/qwen/qwen3-30b-a3b-fp8` 已于 2026-11-20 弃用，调用会返回 `Model has been deprecated`；`@cf/zai-org/glm-4.7-flash`、`@cf/openai/gpt-oss-120b` 这类模型会先吐 `reasoning_content` 再吐正文，所以前端做了思考块分离。

## 本地开发 / 测试

```bash
npm run test      # 纯逻辑测试，不需要联网
npm run dev       # 本地起服务（AI 绑定需 --remote 才能真的打到模型）
```

## 安全提示

- API Token 存 KV，**不要写进代码或 wrangler.toml**
- Token 等价于账户权限，泄露后立即在 Cloudflare 面板吊销重建
- 这个站没有登录鉴权，建议部署后加 Cloudflare Access，或至少别放公开模型 Key
