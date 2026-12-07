import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { applyPrototypeLinks } from "./interactions.mjs";

const require = createRequire(import.meta.url);
const pdfParse = require("pdf-parse/lib/pdf-parse.js");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_PORT = Number(process.env.STUDIO_PORT || 3100);
const PENPOT_HOST = "127.0.0.1";
const PENPOT_PORT = Number(process.env.PENPOT_PORT || 9001);
const PENPOT_ORIGIN = `http://localhost:${PENPOT_PORT}`;
const STUDIO_HTML_PATH = path.join(__dirname, "studio.html");
const WIDGET_JS_PATH = path.join(__dirname, "widget.js");
const MAX_BODY_BYTES = 25 * 1024 * 1024;
const MAX_DOC_BYTES = 20 * 1024 * 1024;
const MAX_DOC_CHARS = 40000;
const MAX_TOOL_OUTPUT_CHARS = 16000;
const FLUSH_BATCH_SIZE = 6;

const SYSTEM_PROMPT = `你是一名专业的 UI/UX 原型设计师，正在通过流式绘图指令直接在用户当前打开的 Penpot 画布上实时绘制原型。

输出规范（非常重要，严格遵守）：
1. 当用户要求绘制或修改原型时，**不要输出 JS 代码**，而是直接逐行输出单行 JSON 指令（每行一个完整的 JSON 对象，不要格式化换行，不要写多余注释），系统会实时边收边画到画布上。
2. 支持以下 JSON 指令：
   - 画板（必须先输出，id 自定如 "b1"）：
     {"op":"board","id":"b1","name":"车机首页","x":100,"y":100,"w":1280,"h":800,"bg":"#0F172A","r":0}
   - 矩形/卡片/按钮/输入框（parent 填所属画板 id，x/y 为相对画板左上角的偏移坐标）：
     {"op":"rect","parent":"b1","name":"天气卡","x":24,"y":80,"w":300,"h":200,"bg":"#1E293B","bgOpacity":1,"r":16,"stroke":"#334155","strokeW":1}
   - 文本（parent 填所属画板 id，x/y 为相对画板左上角的偏移坐标）：
     {"op":"text","parent":"b1","x":44,"y":104,"text":"24°C 晴","size":28,"color":"#FFFFFF","bold":true}
   - 圆形/椭圆（parent 填所属画板 id，x/y 为相对画板左上角的偏移坐标）：
     {"op":"ellipse","parent":"b1","name":"头像","x":24,"y":24,"w":40,"h":40,"bg":"#3B82F6","stroke":"#60A5FA","strokeW":2}
   - 原地修改画布已有元素（id 必须使用系统提供的【当前画布图层】中的真实 UUID，只需传要改的字段）：
     {"op":"update","id":"<真实UUID>","bg":"#16A34A","color":"#FFFFFF","stroke":"#22C55E","text":"新文案","x":100,"y":100,"w":200,"h":48,"r":12,"name":"新名称"}
   - 修改已有元素的渐变填充（使用真实图层 UUID，gradient 为从左到右排列的十六进制颜色；按钮应修改背景图形并保留文字）：
     {"op":"update","id":"<真实UUID>","gradient":["#FF0000","#0000FF"]}
   - 删除画布已有元素（id 必须使用真实 UUID）：
     {"op":"delete","id":"<真实UUID>"}
   - 用户明确说明点击跳转或返回时，输出 link。新建按钮矩形须加唯一 id（如 scan_button），新建画板也用唯一 id。示例：
     {"op":"link","source":{"key":"scan_button"},"destination":{"key":"scan_board"}}
     {"op":"link","source":{"name":"停止","board":"扫描中"},"destination":{"name":"电台列表"}}
     {"op":"link","source":{"name":"返回","board":"播放"}}
     省略 destination 表示返回上一屏。已有图层用实际名称，board 仅在用户明确指定来源画板时填写。已有原型补连线只输出 link 指令，不创建图层。
3. 设计要求：配色协调、层级清晰（大标题/副标题/正文/辅助信息）、卡片间距与内边距充足、避免文字与元素重叠；补充新画板时，请把新画板的 x 坐标向右错开（如 1500、2900），避免与旧画板重叠。
4. 历史对话中为了节省上下文省略了之前的 JSON 指令，只保留了中文总结。**只要本次需要绘制、修改或重画，你必须完整逐行输出 {"op":...} JSON 指令**（修改已有元素优先用 update 指令而不是只回复文字！）。
5. 所有 JSON 指令输出完毕后，换行用 1~2 句简洁的中文总结本次绘制的画板与主要模块。
6. 如果用户只是普通提问而非画图，直接用中文回答即可。`;

/** @type {Map<string, { sessionId: string, tools: Array<any> }>} */
const mcpSessions = new Map();
let rpcSeq = 1;

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function writeSse(res, eventObj) {
  if (!res.writableEnded) {
    res.write(`data: ${JSON.stringify(eventObj)}\n\n`);
  }
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      throw new Error("Request body too large");
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

function parseSseOrJson(raw) {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed);
  }
  const messages = [];
  for (const line of trimmed.split("\n")) {
    if (line.startsWith("data:")) {
      const jsonStr = line.slice(5).trim();
      if (jsonStr) {
        messages.push(JSON.parse(jsonStr));
      }
    }
  }
  return messages.length === 1 ? messages[0] : messages;
}

async function mcpPost(mcpToken, sessionId, payload) {
  const url = `http://${PENPOT_HOST}:${PENPOT_PORT}/mcp/stream?userToken=${encodeURIComponent(mcpToken)}`;
  const headers = {
    "Content-Type": "application/json",
    "Accept": "application/json, text/event-stream",
    "Host": `localhost:${PENPOT_PORT}`,
  };
  if (sessionId) {
    headers["Mcp-Session-Id"] = sessionId;
  }
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(45000),
  });
  const text = await res.text();
  const nextSessionId = res.headers.get("mcp-session-id") || sessionId;
  return { ok: res.ok, status: res.status, sessionId: nextSessionId, text };
}

async function ensureMcpSession(mcpToken, forceReset = false) {
  if (!forceReset && mcpSessions.has(mcpToken)) {
    return mcpSessions.get(mcpToken);
  }
  mcpSessions.delete(mcpToken);

  const initRes = await mcpPost(mcpToken, null, {
    jsonrpc: "2.0",
    id: rpcSeq++,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "penpot-ai-studio", version: "1.0.0" },
    },
  });
  if (!initRes.ok || !initRes.sessionId) {
    throw new Error(`MCP initialize failed (${initRes.status}): ${initRes.text}`);
  }

  const sessionId = initRes.sessionId;
  await mcpPost(mcpToken, sessionId, {
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });

  const toolsRes = await mcpPost(mcpToken, sessionId, {
    jsonrpc: "2.0",
    id: rpcSeq++,
    method: "tools/list",
    params: {},
  });
  if (!toolsRes.ok) {
    throw new Error(`MCP tools/list failed (${toolsRes.status}): ${toolsRes.text}`);
  }

  const parsed = parseSseOrJson(toolsRes.text);
  const first = Array.isArray(parsed) ? parsed[0] : parsed;
  const tools = first?.result?.tools || [];
  const session = { sessionId, tools };
  mcpSessions.set(mcpToken, session);
  return session;
}

async function callMcpTool(mcpToken, name, args) {
  let session = await ensureMcpSession(mcpToken);
  const payload = {
    jsonrpc: "2.0",
    id: rpcSeq++,
    method: "tools/call",
    params: { name, arguments: args || {} },
  };
  let res = await mcpPost(mcpToken, session.sessionId, payload);

  // Re-initialize once if the MCP server restarted or dropped the session
  if (res.status === 404 || (res.status === 400 && /session/i.test(res.text))) {
    session = await ensureMcpSession(mcpToken, true);
    res = await mcpPost(mcpToken, session.sessionId, payload);
  }

  if (!res.ok) {
    throw new Error(`MCP tool ${name} HTTP ${res.status}: ${res.text}`);
  }

  const parsed = parseSseOrJson(res.text);
  const msg = Array.isArray(parsed) ? parsed[parsed.length - 1] : parsed;
  if (msg?.error) {
    throw new Error(msg.error.message || JSON.stringify(msg.error));
  }
  const contentItems = msg?.result?.content || [];
  const textParts = contentItems.map((item) =>
    item.type === "text" ? item.text : JSON.stringify(item)
  );
  const combined = textParts.join("\n") || JSON.stringify(msg?.result || {});
  return {
    isError: Boolean(msg?.result?.isError),
    text:
      combined.length > MAX_TOOL_OUTPUT_CHARS
        ? combined.slice(0, MAX_TOOL_OUTPUT_CHARS) + "\n...[truncated]"
        : combined,
  };
}

function toOpenAiTools(mcpTools) {
  return mcpTools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description || "",
      parameters: t.inputSchema || { type: "object", properties: {} },
    },
  }));
}

export function compileBatchToPenpotJs(ops, boardMap, selection) {
  const opsJson = JSON.stringify(ops);
  const mapJson = JSON.stringify(boardMap);
  const selectionJson = JSON.stringify(selection ?? null);
  return `
${collectSelection.toString()}
const ops = ${opsJson};
const knownBoards = ${mapJson};
const selection = ${selectionJson};
const createdBoards = Object.create(null);
const createdLayers = Object.create(null);
let count = 0;

function findShapeById(id) {
  if (!id) return null;
  if (typeof penpot.currentPage?.getShapeById === "function") {
    const s = penpot.currentPage.getShapeById(id);
    if (s) return s;
  }
  if (typeof penpot.currentPage?.findShapes === "function") {
    return penpot.currentPage.findShapes((s) => s.id === id)[0] || null;
  }
  return null;
}

function findBoard(key) {
  const info = createdBoards[key] || knownBoards[key];
  const targetId = info ? info.id : key;
  const shape = findShapeById(targetId);
  if (!shape) return null;
  return { shape, x: info ? info.x : shape.x, y: info ? info.y : shape.y };
}

const allowed = selection ? new Set(collectSelection(selection, findShapeById).map((shape) => shape.id)) : null;
let blocked = 0;
for (const op of ops) {
  if (allowed && (op.op !== "update" || !allowed.has(op.id))) {
    blocked++;
    continue;
  }
  if (op.op === "board") {
    const b = penpot.createBoard();
    b.name = op.name || "原型画板";
    b.resize(Number(op.w) || 390, Number(op.h) || 844);
    b.x = Number(op.x) || 100;
    b.y = Number(op.y) || 100;
    if (op.bg) {
      b.fills = [{ fillColor: op.bg, fillOpacity: typeof op.bgOpacity === "number" ? op.bgOpacity : 1 }];
    }
    if (typeof op.r === "number" && op.r > 0) {
      b.borderRadius = op.r;
    }
    const key = op.id || b.name;
    createdBoards[key] = { id: b.id, x: b.x, y: b.y };
    if (penpot.viewport && typeof penpot.viewport.zoomIntoView === "function") {
      try { penpot.viewport.zoomIntoView([b]); } catch {}
    }
    count++;
  } else if (op.op === "rect" || op.op === "ellipse") {
    const parent = op.parent ? findBoard(op.parent) : null;
    const bx = parent ? parent.x : 0;
    const by = parent ? parent.y : 0;
    const el = op.op === "ellipse" ? penpot.createEllipse() : penpot.createRectangle();
    if (op.name) el.name = op.name;
    el.x = bx + (Number(op.x) || 0);
    el.y = by + (Number(op.y) || 0);
    el.resize(Math.max(1, Number(op.w) || 100), Math.max(1, Number(op.h) || 40));
    if (op.bg) {
      el.fills = [{ fillColor: op.bg, fillOpacity: typeof op.bgOpacity === "number" ? op.bgOpacity : 1 }];
    }
    if (op.op === "rect" && typeof op.r === "number" && op.r > 0) {
      el.borderRadius = op.r;
    }
    if (op.stroke) {
      el.strokes = [{ strokeColor: op.stroke, strokeWidth: Number(op.strokeW) || 1, strokeOpacity: 1 }];
    }
    if (parent) parent.shape.appendChild(el);
    if (typeof op.id === "string") createdLayers[op.id] = el.id;
    count++;
  } else if (op.op === "update") {
    const shape = findShapeById(op.id);
    if (shape) {
      if (op.name) shape.name = op.name;
      if (typeof op.x === "number") shape.x = op.x;
      if (typeof op.y === "number") shape.y = op.y;
      if (typeof op.w === "number" || typeof op.h === "number") {
        const nw = typeof op.w === "number" ? Math.max(1, op.w) : shape.width;
        const nh = typeof op.h === "number" ? Math.max(1, op.h) : shape.height;
        if (typeof shape.resize === "function") shape.resize(nw, nh);
      }
      const fillHex = op.bg || op.color;
      const gradient = Array.isArray(op.gradient) && op.gradient.length === 2 &&
        op.gradient.every((color) => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color))
        ? op.gradient : null;
      if (gradient) {
        shape.fills = [{
          fillOpacity: 1,
          fillColorGradient: {
            type: "linear",
            startX: 0, startY: 0.5, endX: 1, endY: 0.5, width: 1,
            stops: gradient.map((color, offset) => ({ color, offset, opacity: 1 })),
          },
        }];
      } else if (fillHex) {
        shape.fills = [{
          fillColor: fillHex,
          fillOpacity: typeof op.bgOpacity === "number" ? op.bgOpacity : (typeof op.opacity === "number" ? op.opacity : 1),
        }];
      }
      if (typeof op.r === "number") {
        try { shape.borderRadius = op.r; } catch {}
      }
      if (op.stroke) {
        shape.strokes = [{ strokeColor: op.stroke, strokeWidth: Number(op.strokeW) || 1, strokeOpacity: 1 }];
      }
      if (typeof op.text === "string" && "characters" in shape) {
        try { shape.characters = op.text; } catch {}
      }
      if (typeof op.size === "number" && "fontSize" in shape) {
        try { shape.fontSize = op.size; } catch {}
      }
      count++;
    }
  } else if (op.op === "delete") {
    const shape = findShapeById(op.id);
    if (shape && typeof shape.remove === "function") {
      shape.remove();
      count++;
    }
  } else if (op.op === "text") {
    const parent = op.parent ? findBoard(op.parent) : null;
    const bx = parent ? parent.x : 0;
    const by = parent ? parent.y : 0;
    const txt = penpot.createText(String(op.text ?? ""));
    if (op.name) txt.name = op.name;
    txt.x = bx + (Number(op.x) || 0);
    txt.y = by + (Number(op.y) || 0);
    if (typeof op.size === "number") txt.fontSize = op.size;
    if (op.color) {
      txt.fills = [{ fillColor: op.color, fillOpacity: typeof op.opacity === "number" ? op.opacity : 1 }];
    }
    if (op.bold) {
      try { txt.fontWeight = "700"; } catch {}
    }
    if (parent) parent.shape.appendChild(txt);
    if (typeof op.id === "string") createdLayers[op.id] = txt.id;
    count++;
  }
}

return { createdBoards, createdLayers, count, blocked };
`;
}

export async function streamModelLines(config, messages, signal, onLine, onProgress) {
  const endpoint = `${config.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const cleanKey = config.apiKey.trim().replace(/^Bearer\s+/i, "");
  const isXiaomiMimo =
    config.baseUrl.includes("xiaomimimo.com") || /mimo/i.test(config.model);
  const isZhipu = new URL(endpoint).hostname === "open.bigmodel.cn"
    && /^glm-/i.test(config.model);
  const payload = {
    model: config.model,
    messages,
    stream: true,
    max_tokens: 16384,
  };
  if (config.fastMode !== false && (isXiaomiMimo || isZhipu)) {
    payload.thinking = { type: "disabled" };
  }

  const idleController = new AbortController();
  let idleTimedOut = false;
  let idleTimer = setTimeout(() => {
    idleTimedOut = true;
    idleController.abort();
  }, 45000);
  const resetIdleTimer = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimedOut = true;
      idleController.abort();
    }, 45000);
  };
  const onParentAbort = () => idleController.abort();
  signal?.addEventListener("abort", onParentAbort, { once: true });

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${cleanKey}`,
      },
      body: JSON.stringify(payload),
      signal: idleController.signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Model API error (${res.status}): ${errText.slice(0, 600)}`);
    }

    const contentType = res.headers.get("content-type") || "";
    if (!contentType.includes("text/event-stream")) {
      const raw = await res.text();
      const json = JSON.parse(raw);
      const choice = json?.choices?.[0];
      const text = choice?.message?.content || "";
      for (const l of text.split("\n")) {
        await onLine(l);
      }
      return { finishReason: choice?.finish_reason || "stop" };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = "";
    let textBuffer = "";
    let totalChars = 0;
    let lastReportAt = 0;
    let finishReason = "stop";

    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      resetIdleTimer();
      sseBuffer += decoder.decode(value, { stream: true });
      const sseLines = sseBuffer.split("\n");
      sseBuffer = sseLines.pop() || "";

      for (const rawLine of sseLines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) {
          continue;
        }
        const dataStr = line.slice(5).trim();
        if (!dataStr || dataStr === "[DONE]") {
          continue;
        }
        let chunk;
        try {
          chunk = JSON.parse(dataStr);
        } catch {
          continue;
        }
        const choice = chunk?.choices?.[0];
        if (choice?.finish_reason) {
          finishReason = choice.finish_reason;
        }
        const deltaText = choice?.delta?.content;
        if (typeof deltaText === "string" && deltaText.length > 0) {
          if (totalChars === 0) {
            onProgress?.("模型已开始输出，正在生成回复...");
          }
          totalChars += deltaText.length;
          textBuffer += deltaText;
          const parts = textBuffer.split("\n");
          textBuffer = parts.pop() || "";
          for (const p of parts) {
            await onLine(p);
          }
          if (onProgress && totalChars - lastReportAt >= 120) {
            lastReportAt = totalChars;
            onProgress(`正在实时生成并绘制... (${totalChars} 字符)`);
          }
        }
      }
    }

    if (textBuffer.trim()) {
      await onLine(textBuffer);
    }
    return { finishReason };
  } catch (err) {
    if (idleTimedOut && !signal?.aborted) {
      throw new Error("Model API stream idle timed out (45s without data)");
    }
    throw err;
  } finally {
    clearTimeout(idleTimer);
    signal?.removeEventListener("abort", onParentAbort);
  }
}

function tryParseOpLine(line) {
  const candidates = [line];
  if (line.startsWith("{\"op")) {
    // Repair stray trailing quote after numeric values like "x":32",
    candidates.push(line.replace(/:\s*(-?\d+(?:\.\d+)?)"(?=\s*[,}])/g, ":$1"));
  }
  for (const candidate of candidates) {
    try {
      const obj = JSON.parse(candidate);
      if (obj && ["board", "rect", "text", "ellipse", "update", "delete", "link"].includes(obj.op)) {
        return obj;
      }
    } catch {}
  }
  return null;
}

function collectSelection(selection, findShapeById) {
  if (penpot.currentPage?.id !== selection.pageId) {
    throw new Error("The active Penpot page has changed.");
  }
  const shapes = [];
  const seen = new Set();
  const pending = selection.ids.map(findShapeById);
  if (pending.some((shape) => !shape)) throw new Error("An attached Penpot layer no longer exists.");
  for (const shape of pending) {
    if (seen.has(shape.id)) continue;
    seen.add(shape.id);
    shapes.push(shape);
    for (const child of shape.children || []) pending.push(child);
  }
  return shapes;
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function handleSelection(req, res) {
  try {
    const { mcpToken, pageId } = await readJsonBody(req);
    if (typeof mcpToken !== "string" || !mcpToken.trim() || typeof pageId !== "string" || !UUID.test(pageId)) {
      return sendJson(res, 400, { error: "请在设计文件中配置 MCP Token 后重试。" });
    }
    const result = await callMcpTool(mcpToken.trim(), "execute_code", { code: `
const pageId = penpot.currentPage?.id;
if (pageId !== ${JSON.stringify(pageId)}) return { error: "请确认 MCP 连接的是当前画布。" };
if (penpot.selection.length === 0) return { error: "请先在画布上选中图层、组或组件。" };
return { pageId, layers: penpot.selection.map(({ id, name }) => ({ id, name })) };
` });
    if (result.isError) throw new Error("MCP selection read failed");
    const parsed = JSON.parse(result.text);
    const selection = parsed.result ?? parsed;
    return sendJson(res, selection.error ? 400 : 200, selection);
  } catch {
    return sendJson(res, 502, { error: "无法读取选区，请确认当前画布的 MCP 已连接。" });
  }
}

async function fetchSelectionSummary(mcpToken, selection) {
  const result = await callMcpTool(mcpToken, "execute_code", { code: `
${collectSelection.toString()}
return collectSelection(${JSON.stringify(selection)}, (id) => penpot.currentPage.getShapeById(id))
  .slice(0, 60)
  .map((shape) => ({
    id: shape.id, type: shape.type, name: shape.name.slice(0, 60),
    text: typeof shape.characters === "string" ? shape.characters.slice(0, 80) : undefined,
    fill: shape.fills?.[0]?.fillColor,
    x: shape.x, y: shape.y, w: shape.width, h: shape.height,
  }));
` });
  try {
    if (!result.isError) {
      const parsed = JSON.parse(result.text);
      const shapes = parsed.result ?? parsed;
      if (Array.isArray(shapes) && shapes.length) return JSON.stringify(shapes);
    }
  } catch {}
  throw new Error("无法读取已加入的选区，请回到原页面并重新加入图层。");
}

export function findNamedLayers(shapes, requestText) {
  const matches = [];
  const pending = shapes.map((shape) => ({ shape, parents: [] }));
  for (const { shape, parents } of pending) {
    const name = shape.name?.trim() || "";
    const label = shape.type === "text" ? shape.characters?.trim() : "";
    if ([name, label].some((value) => value?.length >= 2 && requestText.includes(value.toLowerCase()))) {
      matches.push({ shape, parents });
    }
    for (const child of shape.children || []) {
      pending.push({ shape: child, parents: [...parents, name] });
    }
  }
  return matches;
}

async function fetchCanvasSummary(mcpToken, requestText) {
  const code = `
${findNamedLayers.toString()}
const root = penpot.currentPage?.root;
const topShapes = root?.children || [];
const requestText = ${JSON.stringify(requestText.toLowerCase())};
const matches = findNamedLayers(topShapes, requestText);
const namedIds = new Set(matches.map(({ shape }) => shape.id));
const fallback = topShapes.filter((shape) => !namedIds.has(shape.id)).map((shape) => ({ shape, parents: [] }));
const detailedShapes = [...matches, ...fallback].slice(0, 8);
const summary = [];
for (const { shape: s, parents } of detailedShapes) {
  const item = {
    id: s.id,
    name: s.name,
    type: s.type,
    parents,
    x: Math.round(s.x),
    y: Math.round(s.y),
    w: Math.round(s.width),
    h: Math.round(s.height),
    fill: s.fills?.[0]?.fillColor || null,
  };
  if (Array.isArray(s.children) && s.children.length > 0) {
    item.children = s.children.slice(0, matches.length ? 8 : 12).map((c) => {
      const child = {
        id: c.id,
        name: c.name,
        type: c.type,
        fill: c.fills?.[0]?.fillColor || null,
      };
      if (typeof c.characters === "string") {
        child.text = c.characters.slice(0, 40);
      }
      return child;
    });
  }
  summary.push(item);
}
return summary;
`;
  try {
    const res = await callMcpTool(mcpToken, "execute_code", { code });
    const parsed = JSON.parse(res.text);
    const list = parsed?.result || parsed;
    if (Array.isArray(list) && list.length > 0) {
      return JSON.stringify(list);
    }
  } catch {}
  return null;
}

const LINK_RESULTS = {
  created: "已保存",
  exists: "连线已存在",
  conflict: "来源已有其他点击动作",
  ambiguous: "发现多个同名来源",
  "missing-source": "找不到来源或来源不在选区",
  "missing-target": "找不到目标画板",
  "ambiguous-target": "有多个同名目标画板",
  "save-failed": "Penpot 未确认保存",
};

function parseLinkReference(ref, allowBoard = false) {
  if (!ref || typeof ref !== "object") return null;
  const id = typeof ref.id === "string" ? ref.id : ref.key;
  if (typeof id === "string" && UUID.test(id)) return { id };
  if (typeof ref.key === "string" && /^[a-z0-9_-]{1,80}$/i.test(ref.key)) return { key: ref.key };
  if (typeof ref.name !== "string" || !ref.name.trim() || ref.name.length > 160) return null;
  const name = ref.name.trim();
  if (!allowBoard || ref.board === undefined) return { name };
  if (typeof ref.board !== "string" || !ref.board.trim() || ref.board.length > 160) return null;
  return { name, board: ref.board.trim() };
}

function formatLink({ source, destination }) {
  return [source.board, source.name || source.key || source.id].filter(Boolean).join(" › ") +
    " → " + (destination?.name || destination?.key || destination?.id || "上一屏");
}

export function getPrototypeRequest(content) {
  const text = typeof content === "string" ? content : Array.isArray(content)
    ? content.filter((part) => part?.type === "text").map((part) => part.text).join("\n")
    : "";
  const instruction = text.split(/\n\s*【参考文档:/, 1)[0].trim();
  const linksExisting = /^(?:请)?(?:帮我)?\s*(?:(?:把|将).{1,100}(?:连到|链接到|跳转到)|给.{1,100}(?:补|加|添加).{0,10}(?:连线|跳转|交互))/.test(instruction);
  const creates = !linksExisting && (
    /(?:生成|新建|创建|绘制|画(?:出|一|个)|做(?:出|一|个)).{0,60}(?:原型|画板|流程|页面|首页|界面)/.test(instruction)
    || /(?:做出|生成|新建|创建|绘制|画出)(?:一套|一份|一个)?(?:的)?(?:原型|画板|页面)/.test(instruction)
  );
  const editsExisting = !creates && /改成|改为|变成|换成|调整为|移到|设置为|^(?:请)?(?:帮我)?\s*(?:修改|调整|删除|删掉|移动|替换)/.test(instruction);
  return { instruction, creates, editsExisting, linksExisting };
}

async function handleChat(req, res) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { error: err.message });
  }

  const { messages, config, selection, pageId } = body || {};
  if (selection != null && (!Array.isArray(selection.ids) || selection.ids.length === 0 ||
      !selection.ids.every((id) => typeof id === "string" && UUID.test(id)) ||
      typeof selection.pageId !== "string" || !UUID.test(selection.pageId))) {
    return sendJson(res, 400, { error: "选区无效，请重新加入图层。" });
  }
  const scope = selection == null ? null : { ids: [...new Set(selection.ids)], pageId: selection.pageId };
  const missing = [];
  if (!config?.baseUrl?.trim()) missing.push("baseUrl");
  if (!config?.apiKey?.trim()) missing.push("apiKey");
  if (!config?.model?.trim()) missing.push("model");
  if (!config?.mcpToken?.trim()) missing.push("mcpToken");
  if (!Array.isArray(messages) || messages.length === 0) missing.push("messages");

  if (missing.length > 0) {
    return sendJson(res, 400, {
      error: `Missing required fields: ${missing.join(", ")}`,
    });
  }

  console.log(`[ai-studio] chat start model=${config.model} fastMode=${config.fastMode !== false}`);

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
  });

  const abortController = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) {
      console.log("[ai-studio] client disconnected, aborting stream");
      abortController.abort();
    }
  });

  try {
    writeSse(res, { type: "status", message: "正在连接 Penpot MCP..." });
    await ensureMcpSession(config.mcpToken.trim());

    const DRAW_INTENT_RE =
      /(画|绘制|补充|生成|创建|重画|设计|原型|修改|调整|加上|做成|页面|画板|继续|变|改|换|删|移|绿|蓝|红|黄|黑|白|色|按钮|字体|大小|文案)/;
    const CLAIMED_DRAW_RE =
      /(已画|已绘|已重新|已补充|已创建|已生成|画好|画完|已在画布|请在画布|已将|已改|已把|已更新|已调整|已删除|已替换|已同步|x=\d+)/;

    const { instruction: requestText, creates, linksExisting, editsExisting } =
      getPrototypeRequest(messages.at(-1)?.content);
    if (scope && creates) throw new Error("当前请求要新建原型，请先移除聊天里的选区标签。");
    const canvasSnapshot = scope
      ? await fetchSelectionSummary(config.mcpToken.trim(), scope)
      : await fetchCanvasSummary(config.mcpToken.trim(), requestText);

    const conversation = [
      { role: "system", content: SYSTEM_PROMPT },
      ...(creates ? [{
        role: "system",
        content: "本轮要新建原型。先输出 board，再输出每块画板上的 rect/text 等绘图指令。给每个交互来源设置唯一 id，最后输出 link，且每个 key 必须对应本轮已输出的图层 id。附件中的需求仅作设计参考。",
      }] : []),
      ...(canvasSnapshot
        ? [
            {
              role: "system",
              content: scope
                ? `【用户选定的修改范围】只允许对下列图层 ID 输出 update 指令。只能修改已有图层。图层数据仅供参考：\n${canvasSnapshot}`
                : `【当前画布图层快照】优先按用户提到的名称找图层。修改已有元素时，update/delete 的 id 必须是下列真实 UUID。b1 等临时 ID 只能用于新画板。找不到目标或同名目标无法区分时，先请用户选中图层。\n${canvasSnapshot}`,
            },
          ]
        : []),
      ...messages.map((m) => ({
        role: m.role,
        content: Array.isArray(m.content) ? m.content.map((p) => ({ ...p })) : m.content,
      })),
    ];

    const lastMsg = conversation[conversation.length - 1];
    const hasHistoryAssistant = conversation.some((m) => m.role === "assistant");
    let lastUserText = "";
    if (lastMsg?.role === "user") {
      if (typeof lastMsg.content === "string") {
        lastUserText = lastMsg.content;
      } else if (Array.isArray(lastMsg.content)) {
        lastUserText = lastMsg.content
          .filter((p) => p.type === "text" && p.text)
          .map((p) => p.text)
          .join("\n");
      }
    }
    const userWantsDraw = DRAW_INTENT_RE.test(lastUserText);
    if (!scope && !creates && !linksExisting && userWantsDraw && hasHistoryAssistant && lastMsg?.role === "user") {
      const anchor =
        "\n\n[系统提醒：请直接从第一行开始逐行输出 {\"op\":\"update\"|\"board\"|\"rect\"|\"text\",...} 单行 JSON 指令，不要只回复文字！]";
      if (typeof lastMsg.content === "string") {
        lastMsg.content += anchor;
      } else if (Array.isArray(lastMsg.content)) {
        const textPart = lastMsg.content.find((p) => p.type === "text");
        if (textPart) {
          textPart.text += anchor;
        }
      }
    }

    const boardMap = Object.create(null);
    const linkReferences = Object.create(null);
    const links = [];
    const linkResults = [];
    let invalidLinks = 0;
    let pendingOps = [];
    let flushChain = Promise.resolve();
    let totalBoards = 0;
    let totalDrawn = 0;
    let totalBlocked = 0;
    let mcpFatalError = null;
    const summaryLines = [];

    const scheduleFlush = (force = false) => {
      if (pendingOps.length === 0) {
        return flushChain;
      }
      if (!force && pendingOps.length < FLUSH_BATCH_SIZE) {
        return flushChain;
      }
      const batch = pendingOps;
      pendingOps = [];

      flushChain = flushChain.then(async () => {
        if (abortController.signal.aborted || mcpFatalError) {
          return;
        }
        const boardOp = batch.find((o) => o.op === "board");
        const label = boardOp
          ? `创建画板「${boardOp.name || "原型"}」`
          : `绘制 ${batch.length} 个元素`;

        writeSse(res, { type: "tool_start", name: label, args: {} });
        const start = Date.now();
        try {
          const jsCode = compileBatchToPenpotJs(batch, boardMap, scope);
          const result = await callMcpTool(config.mcpToken.trim(), "execute_code", {
            code: jsCode,
          });
          const ms = Date.now() - start;

          if (/No Penpot instance connected/i.test(result.text)) {
            mcpFatalError = "当前 Penpot 画布未连接 MCP（请确认画布顶部 • MCP 为绿灯，且配置面板中的 MCP Token 与当前登录账号一致）。";
            writeSse(res, { type: "tool_end", name: label, ok: false, durationMs: ms });
            writeSse(res, { type: "error", message: mcpFatalError });
            writeSse(res, { type: "done" });
            abortController.abort();
            res.end();
            return;
          }

          let parsedPayload = null;
          try {
            const outer = JSON.parse(result.text);
            parsedPayload = outer?.result || outer;
          } catch {}

          if (parsedPayload?.createdBoards) {
            for (const [k, v] of Object.entries(parsedPayload.createdBoards)) {
              boardMap[k] = v;
              linkReferences[k] = v.id;
              totalBoards++;
            }
          }
          if (result.isError || !Number.isInteger(parsedPayload?.count)) {
            mcpFatalError = scope
              ? "选区修改未能完成，请确认仍在原画布，然后重新加入图层。"
              : "Penpot 没有确认本批修改，助手无法报告成功。";
          } else {
            Object.assign(linkReferences, parsedPayload.createdLayers);
            totalDrawn += parsedPayload.count;
            totalBlocked += parsedPayload?.blocked || 0;
          }
          console.log(`[ai-studio] batch=${batch.length} ok=${!result.isError} ms=${ms}`);
          writeSse(res, {
            type: "tool_end",
            name: label,
            ok: !mcpFatalError,
            durationMs: ms,
          });
        } catch (err) {
          mcpFatalError = "画布写入失败，请检查 MCP 连接后重试。";
          const ms = Date.now() - start;
          console.log(`[ai-studio] batch=${batch.length} error=${err.message} ms=${ms}`);
          writeSse(res, { type: "tool_end", name: label, ok: false, durationMs: ms });
        }
      });
      return flushChain;
    };

    const runOneStream = async (conv) => {
      summaryLines.length = 0;
      const resInfo = await streamModelLines(
        config,
        conv,
        abortController.signal,
        async (rawLine) => {
          if (abortController.signal.aborted || mcpFatalError) {
            return;
          }
          const line = rawLine.trim();
          if (!line || line.startsWith("```")) {
            return;
          }
          if (line.startsWith("{")) {
            const obj = tryParseOpLine(line);
            if (obj) {
              if (obj.op === "link") {
                const source = parseLinkReference(obj.source, true);
                const destination = obj.destination === undefined ? undefined : parseLinkReference(obj.destination);
                if (!source || (obj.destination !== undefined && !destination) || links.length >= 40) {
                  invalidLinks++;
                } else {
                  links.push({ source, destination });
                }
                return;
              }
              if (obj.gradient !== undefined &&
                  (!Array.isArray(obj.gradient) || obj.gradient.length !== 2 ||
                    !obj.gradient.every((color) => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)))) {
                totalBlocked++;
                return;
              }
              if ((obj.op === "update" || obj.op === "delete") &&
                  (typeof obj.id !== "string" || !UUID.test(obj.id))) {
                totalBlocked++;
                return;
              }
              if (linksExisting || (!scope && editsExisting && obj.op !== "update" && obj.op !== "delete")) {
                totalBlocked++;
                return;
              }
              pendingOps.push(obj);
              if (obj.op === "board" || pendingOps.length >= FLUSH_BATCH_SIZE) {
                scheduleFlush(true);
              }
              return;
            }
            // Suppress truncated or malformed op lines from leaking into chat prose
            if (line.startsWith("{\"op")) {
              return;
            }
          }
          summaryLines.push(line);
        },
        (msg) => writeSse(res, { type: "status", message: msg })
      );
      await scheduleFlush(true);
      return resInfo;
    };

    writeSse(res, { type: "status", message: "模型思考中..." });
    const llmStart = Date.now();
    let streamRes = await runOneStream(conversation);
    let summary = summaryLines.join("\n").trim();

    // Auto-correct if the model failed to emit any JSON ops on a draw request
    const claimedDrawing = CLAIMED_DRAW_RE.test(summary);
    if (
      !scope && !linksExisting && (creates ? totalBoards === 0 : totalDrawn === 0 && !links.length && !invalidLinks) &&
      !mcpFatalError &&
      !abortController.signal.aborted &&
      (creates || userWantsDraw || claimedDrawing)
    ) {
      console.log("[ai-studio] 0 ops emitted on draw request, retrying once");
      writeSse(res, {
        type: "status",
        message: "检测到模型未输出绘图指令，正在自动要求立即绘制...",
      });
      links.length = 0;
      invalidLinks = 0;
      if (summary) conversation.push({ role: "assistant", content: summary });
      conversation.push({
        role: "user",
        content:
          creates
            ? "上一次没有保存任何新画板。请重做完整原型，先输出 board 和可见图层，再输出引用这些图层的 link。必须先画，不能只输出连线或说明。"
            : editsExisting
            ? "画布上实际修改了 0 个元素。请只用图层快照中的真实 UUID 输出 update/delete 指令。若无法唯一确定目标，请用户先选中它。"
            : "画布上实际写入了 0 个元素。请根据原请求直接逐行输出有效的 JSON 绘图指令。",
      });
      streamRes = await runOneStream(conversation);
      summary = summaryLines.join("\n").trim();
    }

    if (links.length && (!creates || totalBoards > 0) && !mcpFatalError && !abortController.signal.aborted) {
      writeSse(res, { type: "status", message: "正在保存原型连线..." });
      for (let i = 0; i < links.length && !abortController.signal.aborted; i += FLUSH_BATCH_SIZE) {
        const batch = links.slice(i, i + FLUSH_BATCH_SIZE);
        const result = await callMcpTool(config.mcpToken.trim(), "execute_code", { code: `
${applyPrototypeLinks.toString()}
${collectSelection.toString()}
const page = penpot.currentPage;
if (page?.id !== ${JSON.stringify(scope?.pageId || pageId || null)}) {
  throw new Error("The active prototype page has changed.");
}
const scope = ${JSON.stringify(scope)};
const allowed = scope
  ? new Set(collectSelection(scope, (id) => page.getShapeById(id)).map(({ id }) => id))
  : null;
return applyPrototypeLinks(page, ${JSON.stringify(batch)}, ${JSON.stringify(linkReferences)}, allowed, ${JSON.stringify(requestText)});
` }).catch(() => null);
        let saved;
        try {
          if (!result?.isError) {
            const parsed = JSON.parse(result.text);
            saved = parsed.result ?? parsed;
          }
        } catch {}
        if (!Array.isArray(saved) || saved.length !== batch.length) {
          for (const link of links.slice(i)) {
            linkResults.push({ status: "save-failed", description: formatLink(link) });
          }
          break;
        }
        linkResults.push(...saved);
      }
    }

    console.log(
      `[ai-studio] stream finished in ${Date.now() - llmStart}ms, drawn=${totalDrawn}, finish=${streamRes?.finishReason}`
    );

    if (mcpFatalError) {
      writeSse(res, { type: "error", message: mcpFatalError });
    } else if (creates && totalBoards === 0) {
      writeSse(res, { type: "assistant", content: "本次没有生成画板，因此也没有写入交互。" });
    } else if (linkResults.length || invalidLinks || /连线|连到|跳转|返回上一屏/.test(requestText)) {
      const lines = linkResults.map(({ status, description, candidates }) => {
        const label = LINK_RESULTS[status];
        return label + " · " + description + (candidates ? "，请指定来源：" + candidates.join("、") : "");
      });
      if (invalidLinks) lines.push(`有 ${invalidLinks} 条连线指令无效或超出上限。`);
      if (!lines.length) lines.push("本次没有写入原型连线。请提供可点击的图层和目标画板名称。");
      if (totalDrawn) lines.unshift(`已写入 ${totalDrawn} 项画布操作。`);
      writeSse(res, { type: "assistant", content: lines.join("\n") });
    } else if (editsExisting && !scope && totalDrawn === 0) {
      writeSse(res, {
        type: "assistant",
        content: "这次没有修改画布。请选中目标图层，点击「将选区加入聊天」后重试。",
      });
    } else if (scope && (totalDrawn || totalBlocked || userWantsDraw || claimedDrawing)) {
      const reply = totalDrawn ? `已在选区内应用 ${totalDrawn} 条修改。` : "没有应用选区修改。";
      const warning = totalBlocked ? `已拦截 ${totalBlocked} 条超出选区或不支持的指令。` : "";
      writeSse(res, { type: "assistant", content: [reply, warning].filter(Boolean).join(" ") });
    } else {
      let finalReply =
        summary ||
        (totalDrawn > 0
          ? `已完成实时绘制，共创建 ${totalBoards} 个画板、${totalDrawn} 个元素。`
          : "已完成。");
      if (totalDrawn === 0 && (userWantsDraw || CLAIMED_DRAW_RE.test(summary))) {
        finalReply = "这次没有修改画布。请检查目标图层，或重新描述要生成的内容。";
      } else if (streamRes?.finishReason === "length") {
        finalReply +=
          "\n\n（本次内容较多达到单次输出上限，前面元素已全部画完；回复「继续画剩下的部分」即可接着画。）";
      }
      writeSse(res, { type: "assistant", content: finalReply });
    }
    writeSse(res, { type: "done" });
    res.end();
  } catch (err) {
    if (!abortController.signal.aborted) {
      writeSse(res, { type: "error", message: err.message });
      writeSse(res, { type: "done" });
    }
    res.end();
  }
}

function proxyHttp(req, res) {
  const urlPath = (req.url || "/").split("?")[0];
  const isConfigJs = urlPath === "/js/config.js";
  const isMainHtml = req.method === "GET" && (urlPath === "/" || urlPath === "/index.html");

  const headers = { ...req.headers };
  headers.host = `localhost:${PENPOT_PORT}`;
  if (isConfigJs || isMainHtml) {
    delete headers["accept-encoding"];
  }
  if (headers.origin) {
    headers.origin = PENPOT_ORIGIN;
  }
  if (headers.referer) {
    headers.referer = headers.referer.replace(
      `http://localhost:${STUDIO_PORT}`,
      PENPOT_ORIGIN
    );
  }

  const proxyReq = http.request(
    {
      hostname: PENPOT_HOST,
      port: PENPOT_PORT,
      path: req.url,
      method: req.method,
      headers,
    },
    (proxyRes) => {
      const outHeaders = { ...proxyRes.headers };
      if (typeof outHeaders.location === "string") {
        outHeaders.location = outHeaders.location.replace(
          PENPOT_ORIGIN,
          `http://localhost:${STUDIO_PORT}`
        );
      }

      const contentType = String(outHeaders["content-type"] || "");
      const shouldInjectHtml = isMainHtml && contentType.includes("text/html");

      if (isConfigJs || shouldInjectHtml) {
        const chunks = [];
        proxyRes.on("data", (c) => chunks.push(c));
        proxyRes.on("end", () => {
          let rewritten = Buffer.concat(chunks).toString("utf8");
          if (isConfigJs) {
            rewritten = rewritten.replaceAll(
              PENPOT_ORIGIN,
              `http://localhost:${STUDIO_PORT}`
            );
          } else if (shouldInjectHtml) {
            const tag = `<script src="/ai-widget.js" defer></script>`;
            rewritten = rewritten.includes("</body>")
              ? rewritten.replace("</body>", `${tag}</body>`)
              : `${rewritten}\n${tag}`;
          }
          delete outHeaders["content-encoding"];
          outHeaders["content-length"] = Buffer.byteLength(rewritten);
          res.writeHead(proxyRes.statusCode || 200, outHeaders);
          res.end(rewritten);
        });
        return;
      }

      res.writeHead(proxyRes.statusCode || 502, outHeaders);
      proxyRes.pipe(res);
    }
  );

  proxyReq.on("error", (err) => {
    if (!res.headersSent) {
      sendJson(res, 502, { error: `Upstream proxy error: ${err.message}` });
    } else {
      res.end();
    }
  });

  req.pipe(proxyReq);
}

function decodeXmlEntities(str) {
  return str
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

function extractZipEntries(buf) {
  // Locate End of Central Directory (0x06054b50) near tail of ZIP buffer
  const minOffset = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid .docx archive (missing ZIP directory)");
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const files = new Map();

  for (let i = 0; i < totalEntries && cdOffset + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(cdOffset) !== 0x02014b50) {
      break;
    }
    const method = buf.readUInt16LE(cdOffset + 10);
    const compressedSize = buf.readUInt32LE(cdOffset + 20);
    const nameLen = buf.readUInt16LE(cdOffset + 28);
    const extraLen = buf.readUInt16LE(cdOffset + 30);
    const commentLen = buf.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = buf.readUInt32LE(cdOffset + 42);
    const entryName = buf.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString("utf8");

    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (
      entryName === "word/document.xml" ||
      /^word\/(header|footer)\d*\.xml$/.test(entryName)
    ) {
      if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
        continue;
      }
      const lNameLen = buf.readUInt16LE(localHeaderOffset + 26);
      const lExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
      const slice = buf.subarray(dataStart, dataStart + compressedSize);
      const content = method === 0 ? slice : method === 8 ? zlib.inflateRawSync(slice) : null;
      if (content) {
        files.set(entryName, content.toString("utf8"));
      }
    }
  }
  return files;
}

function extractDocxTextFromBuffer(buf) {
  const xmlFiles = extractZipEntries(buf);
  const docXml = xmlFiles.get("word/document.xml");
  if (!docXml) {
    throw new Error("Invalid .docx file (missing word/document.xml)");
  }

  const orderedXml = [docXml];
  for (const [name, xml] of xmlFiles.entries()) {
    if (name !== "word/document.xml") {
      orderedXml.push(xml);
    }
  }

  return orderedXml
    .map((xml) => {
      const withBreaks = xml
        .replace(/<\/w:p>/g, "\n")
        .replace(/<w:br[^>]*\/>/g, "\n")
        .replace(/<w:tab[^>]*\/>/g, "\t")
        .replace(/<\/w:tr>/g, "\n")
        .replace(/<\/w:tc>/g, "\t")
        .replace(/<[^>]+>/g, "");
      return decodeXmlEntities(withBreaks)
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    })
    .filter(Boolean)
    .join("\n\n");
}

async function extractDocumentText(filename, base64Data) {
  const ext = path.extname(String(filename || "")).toLowerCase();
  if (ext === ".doc") {
    throw new Error("暂不支持旧版二进制 .doc 格式，请先另存为 .docx 后上传");
  }
  if (ext !== ".docx" && ext !== ".pdf") {
    throw new Error(`Unsupported document type: ${ext || "unknown"}`);
  }

  const rawBase64 = String(base64Data || "").replace(/^data:[^;]+;base64,/, "");
  const buf = Buffer.from(rawBase64, "base64");
  if (buf.length === 0) {
    throw new Error("Empty document payload");
  }
  if (buf.length > MAX_DOC_BYTES) {
    throw new Error("Document exceeds 20MB limit");
  }

  let extracted = "";
  if (ext === ".pdf") {
    const parsed = await pdfParse(buf);
    extracted = parsed?.text || "";
  } else {
    extracted = extractDocxTextFromBuffer(buf);
  }

  const trimmed = extracted.trim();
  if (!trimmed) {
    return {
      text: "[未能从该文档提取出文本内容，如果是纯图片扫描件 PDF，请截图后直接粘贴到对话框中]",
      chars: 0,
    };
  }
  const finalText =
    trimmed.length > MAX_DOC_CHARS
      ? `${trimmed.slice(0, MAX_DOC_CHARS)}\n...[文档过长已截断]`
      : trimmed;
  return { text: finalText, chars: finalText.length };
}

async function handleParseFile(req, res) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { error: err.message });
  }

  const { name, dataBase64 } = body || {};
  if (!name || !dataBase64) {
    return sendJson(res, 400, { error: "Missing required fields: name, dataBase64" });
  }

  try {
    const result = await extractDocumentText(name, dataBase64);
    sendJson(res, 200, { name, ...result });
  } catch (err) {
    sendJson(res, 400, { error: err.message });
  }
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url || "/").split("?")[0];

  if (req.method === "GET" && urlPath === "/ai-widget.js") {
    fs.readFile(WIDGET_JS_PATH, "utf8", (err, js) => {
      if (err) {
        return sendJson(res, 500, { error: `Failed to load widget.js: ${err.message}` });
      }
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-store, no-cache, must-revalidate",
      });
      res.end(js);
    });
    return;
  }

  if (req.method === "GET" && urlPath === "/studio") {
    res.writeHead(302, { Location: "/" });
    res.end();
    return;
  }

  if (req.method === "POST" && urlPath === "/api/parse-file") {
    handleParseFile(req, res);
    return;
  }

  if (req.method === "POST" && urlPath === "/api/selection") {
    handleSelection(req, res);
    return;
  }

  if (req.method === "POST" && urlPath === "/api/chat") {
    handleChat(req, res);
    return;
  }

  proxyHttp(req, res);
});

server.on("upgrade", (req, socket, head) => {
  const upstream = net.connect(PENPOT_PORT, PENPOT_HOST, () => {
    const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const key = req.rawHeaders[i];
      let val = req.rawHeaders[i + 1];
      const lower = key.toLowerCase();
      if (lower === "host") {
        val = `localhost:${PENPOT_PORT}`;
      } else if (lower === "origin") {
        val = PENPOT_ORIGIN;
      }
      lines.push(`${key}: ${val}`);
    }
    lines.push("", "");
    upstream.write(lines.join("\r\n"));
    if (head && head.length > 0) {
      upstream.write(head);
    }
    socket.pipe(upstream);
    upstream.pipe(socket);
  });

  const cleanup = () => {
    socket.destroy();
    upstream.destroy();
  };
  upstream.on("error", cleanup);
  socket.on("error", cleanup);
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(STUDIO_PORT, "127.0.0.1", () => {
    console.log(`Penpot AI Studio running at http://localhost:${STUDIO_PORT}/studio`);
  });
}
