(() => {
  if (window.top !== window.self || document.getElementById("penpot-ai-widget-host")) {
    return;
  }

  const STORAGE_KEY = "penpot_ai_studio_config";
  const HISTORY_KEY = "penpot_ai_studio_history";
  const DEFAULT_MCP_TOKEN =
    "eyJhbGciOiJBMjU2S1ciLCJlbmMiOiJBMjU2R0NNIn0.hxIX6-BgD8647QAKvkyw-uw-zXlPupBpxzk-5ApB9orCQ8ELrNWvog.6gaWX8xWbQwSt0IW.UR2cr3B27dMcKRoVxYWxhu1bN3CIYaPsYjCEbfvNryjAPacIYdl3VDKKXTMdUIBslosQhBdbm-akUpQj5OUlRkqhB1_dl427WPRB66moW3_z78yYF3C_hbvNjM1nZePxKLTULE5W2LMbVdyu3HZh5U3dgql7DOnAdGE9vAf0CYTzCBOd3vCcZKyvsOlpJGErOWJEqfzarri7hOQdEklf7tA.HWB8OISbARVKSyAJEAgM2w";

  const host = document.createElement("div");
  host.id = "penpot-ai-widget-host";
  host.style.cssText =
    "position:fixed;right:16px;top:96px;z-index:2147483000;font-family:inherit;";
  function syncWorkspaceVisibility() {
    const screen = new URLSearchParams(window.location.search).get("screen");
    const legacyRoute = window.location.hash.split("?")[0];
    host.hidden = screen ? screen !== "workspace" : legacyRoute !== "#/workspace";
  }

  syncWorkspaceVisibility();
  window.addEventListener("hashchange", syncWorkspaceVisibility);
  window.addEventListener("popstate", syncWorkspaceVisibility);
  window.navigation?.addEventListener("currententrychange", syncWorkspaceVisibility);
  document.body.appendChild(host);

  // Stop keyboard and clipboard events from bubbling to Penpot canvas shortcuts
  for (const evtName of ["keydown", "keyup", "keypress", "paste", "copy", "cut"]) {
    host.addEventListener(evtName, (e) => e.stopPropagation());
  }

  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `
    <style>
      * { box-sizing: border-box; }
      :host {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
        color: #e4e4e7;
      }
      #launcher {
        position: fixed;
        top: 52px;
        right: 16px;
        display: grid;
        place-items: center;
        width: 36px;
        height: 36px;
        padding: 0;
        border-radius: 8px;
        border: 1px solid #323238;
        background: rgba(24, 24, 27, 0.96);
        backdrop-filter: blur(12px);
        color: #f4f4f5;
        font-size: 12.5px;
        font-weight: 600;
        cursor: pointer;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
      }
      #launcher:hover, #launcher[aria-expanded="true"] {
        border-color: #31efb8;
        background: #222226;
        color: #31efb8;
      }
      #launcher:focus-visible { outline: 2px solid #31efb8; outline-offset: 2px; }
      #panel {
        width: 368px;
        max-width: calc(100vw - 24px);
        height: 520px;
        max-height: calc(100vh - 112px);
        display: flex;
        flex-direction: column;
        border-radius: 12px;
        border: 1px solid #323238;
        background: rgba(24, 24, 27, 0.96);
        backdrop-filter: blur(14px);
        color: #e4e4e7;
        box-shadow: 0 16px 44px rgba(0, 0, 0, 0.55);
        overflow: hidden;
      }
      #panel[hidden] { display: none; }
      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 9px 12px;
        border-bottom: 1px solid #2c2c32;
        background: #222226;
        cursor: move;
        user-select: none;
      }
      .title {
        display: flex;
        align-items: center;
        gap: 7px;
        font-size: 12.5px;
        font-weight: 600;
        color: #f4f4f5;
      }
      .dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #31efb8;
        box-shadow: 0 0 8px rgba(49, 239, 184, 0.65);
      }
      .actions { display: flex; gap: 5px; }
      .icon-btn {
        border: 1px solid #3a3a42;
        background: #2b2b31;
        color: #d4d4d8;
        border-radius: 6px;
        padding: 3px 8px;
        font-size: 11px;
        cursor: pointer;
      }
      .icon-btn:hover { background: #383840; color: #fff; }
      .config-box {
        padding: 10px 12px;
        border-bottom: 1px solid #2c2c32;
        background: #1c1c20;
        display: none;
        flex-direction: column;
        gap: 7px;
      }
      .config-box.open { display: flex; }
      .field { display: flex; flex-direction: column; gap: 3px; }
      .field-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      .field label { font-size: 11px; color: #a1a1aa; }
      .field input {
        width: 100%;
        padding: 6px 8px;
        border-radius: 6px;
        border: 1px solid #3a3a42;
        background: #141417;
        color: #f4f4f5;
        font-size: 12px;
        outline: none;
      }
      .field input:focus { border-color: #31efb8; }
      .toggle-key {
        border: 0;
        background: none;
        color: #31efb8;
        font-size: 11px;
        cursor: pointer;
        padding: 0;
      }
      .fast-label {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 11.5px;
        color: #d4d4d8;
        cursor: pointer;
      }
      .config-tip { font-size: 11px; color: #71717a; line-height: 1.4; }
      .messages {
        flex: 1;
        overflow-y: auto;
        padding: 10px 12px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .empty {
        margin: auto 0;
        text-align: center;
        color: #a1a1aa;
        font-size: 12px;
        line-height: 1.6;
      }
      .quick-prompts {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 6px;
        margin-top: 10px;
      }
      .quick-btn {
        border: 1px solid rgba(49, 239, 184, 0.35);
        background: rgba(49, 239, 184, 0.08);
        color: #31efb8;
        border-radius: 999px;
        padding: 4px 10px;
        font-size: 11px;
        cursor: pointer;
      }
      .quick-btn:hover { background: rgba(49, 239, 184, 0.18); }
      .msg {
        max-width: 92%;
        padding: 7px 10px;
        border-radius: 9px;
        font-size: 12.5px;
        line-height: 1.5;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .msg.user {
        align-self: flex-end;
        background: #4f46e5;
        color: #fff;
        border-bottom-right-radius: 3px;
      }
      .msg.assistant {
        align-self: flex-start;
        background: #27272c;
        border: 1px solid #35353c;
        color: #e4e4e7;
        border-bottom-left-radius: 3px;
      }
      .msg.error {
        align-self: flex-start;
        background: rgba(127, 29, 29, 0.45);
        border: 1px solid rgba(248, 113, 113, 0.45);
        color: #fecaca;
      }
      .tool-log {
        align-self: flex-start;
        font-size: 11px;
        color: #a1a1aa;
        background: #202025;
        border: 1px dashed #3a3a42;
        border-radius: 7px;
        padding: 4px 8px;
        max-width: 95%;
      }
      .composer {
        padding: 9px 10px;
        border-top: 1px solid #2c2c32;
        background: #222226;
        display: flex;
        gap: 7px;
        align-items: flex-end;
      }
      .composer textarea {
        flex: 1;
        resize: none;
        height: 38px;
        max-height: 96px;
        padding: 7px 9px;
        border-radius: 8px;
        border: 1px solid #3a3a42;
        background: #141417;
        color: #f4f4f5;
        font-size: 12px;
        font-family: inherit;
        outline: none;
      }
      .composer textarea:focus { border-color: #31efb8; }
      .send-btn {
        height: 38px;
        padding: 0 13px;
        border: 0;
        border-radius: 8px;
        background: #31efb8;
        color: #111827;
        font-size: 12px;
        font-weight: 700;
        cursor: pointer;
        white-space: nowrap;
      }
      .send-btn:hover { background: #26d9a5; }
      .send-btn.stop { background: #ef4444; color: #fff; }
      .attach-btn {
        height: 38px;
        width: 34px;
        border: 1px solid #3a3a42;
        border-radius: 8px;
        background: #2b2b31;
        color: #d4d4d8;
        font-size: 15px;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }
      .attach-btn:hover { background: #383840; border-color: #31efb8; }
      .attachments-bar {
        display: none;
        flex-wrap: wrap;
        gap: 6px;
        padding: 7px 10px 2px;
        border-top: 1px solid #2c2c32;
        background: #1c1c20;
        max-height: 92px;
        overflow-y: auto;
      }
      .attachments-bar.has-items { display: flex; }
      .att-chip {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 3px 7px;
        border-radius: 6px;
        border: 1px solid #3a3a42;
        background: #27272c;
        color: #e4e4e7;
        font-size: 11px;
        max-width: 170px;
      }
      .att-chip.error { border-color: rgba(248, 113, 113, 0.5); color: #fecaca; }
      .att-thumb {
        width: 18px;
        height: 18px;
        border-radius: 3px;
        object-fit: cover;
        flex-shrink: 0;
      }
      .att-name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .att-remove {
        border: 0;
        background: none;
        color: #a1a1aa;
        cursor: pointer;
        padding: 0 2px;
        font-size: 12px;
        line-height: 1;
      }
      .att-remove:hover { color: #fff; }
    </style>

    <button id="launcher" type="button" title="打开原型助手" aria-label="AI 原型助手" aria-controls="panel" aria-expanded="false">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="5" y="7" width="14" height="13" rx="3" />
        <path d="M12 4v3M2 12v3m20-3v3M10 16h4" />
        <circle cx="9" cy="12" r=".8" fill="currentColor" stroke="none" />
        <circle cx="15" cy="12" r=".8" fill="currentColor" stroke="none" />
      </svg>
    </button>

    <section id="panel" aria-label="AI 原型助手" hidden>
      <header class="header" id="drag-handle">
        <div class="title">
          <span class="dot"></span>
          <span>AI 原型助手</span>
        </div>
        <div class="actions">
          <button id="btn-config" class="icon-btn" type="button">配置</button>
          <button id="btn-clear" class="icon-btn" type="button">清空</button>
          <button id="btn-min" class="icon-btn" type="button">收起</button>
        </div>
      </header>

      <div id="config-box" class="config-box">
        <div class="field">
          <label for="cfg-base-url">API Base URL</label>
          <input id="cfg-base-url" type="text" placeholder="https://api.xiaomimimo.com/v1" />
        </div>
        <div class="field">
          <div class="field-row">
            <label for="cfg-api-key">API Key</label>
            <button id="btn-toggle-key" class="toggle-key" type="button">显示</button>
          </div>
          <input id="cfg-api-key" type="password" autocomplete="new-password" spellcheck="false" placeholder="sk-..." />
        </div>
        <div class="field">
          <label for="cfg-model">Model 名称</label>
          <input id="cfg-model" type="text" placeholder="mimo-v2.6-flash" />
        </div>
        <div class="field">
          <label for="cfg-mcp-token">Penpot MCP Token</label>
          <input id="cfg-mcp-token" type="text" />
        </div>
        <label class="fast-label">
          <input id="cfg-fast-mode" type="checkbox" checked />
          <span>极速模式（关闭深度思考，显著提速）</span>
        </label>
        <div class="config-tip">
          配置保存在本地浏览器；画布顶部需保持 <b>• MCP</b> 绿灯连接。
        </div>
      </div>

      <div id="messages" class="messages">
        <div id="empty-state" class="empty">
          直接输入原型需求，模型将边生成边在当前画布实时绘制。
          <div class="quick-prompts">
            <button class="quick-btn" type="button" data-prompt="帮我在画布上画一个简洁的移动端登录页（390x844），包含标题、邮箱密码输入框和蓝色登录按钮">画移动端登录页</button>
            <button class="quick-btn" type="button" data-prompt="帮我在画布上画一个车机天气+音乐双卡片原型（1280x800），深色风格">画车机双卡片</button>
          </div>
        </div>
      </div>

      <div class="actions" style="padding: 4px 10px">
        <button id="btn-selection" class="icon-btn" type="button">将选区加入聊天</button>
      </div>
      <div id="selection-tags" class="attachments-bar"></div>
      <div id="attachments-bar" class="attachments-bar"></div>

      <div class="composer">
        <input id="file-input" type="file" multiple accept="image/*,.pdf,.docx,.md,.txt,.json,.csv,.html" style="display:none;" />
        <button id="btn-attach" class="attach-btn" type="button" title="上传图片、Word (.docx)、PDF 或文本（也可直接 Ctrl+V / Cmd+V 粘贴截图）">📎</button>
        <textarea id="prompt-input" placeholder="描述需求或贴入截图/文档，Enter 发送..."></textarea>
        <button id="btn-send" class="send-btn" type="button">发送</button>
      </div>
    </section>
  `;

  const panel = shadow.getElementById("panel");
  const launcher = shadow.getElementById("launcher");
  const configBox = shadow.getElementById("config-box");
  const messagesEl = shadow.getElementById("messages");
  const emptyState = shadow.getElementById("empty-state");
  const inputEl = shadow.getElementById("prompt-input");
  const sendBtn = shadow.getElementById("btn-send");
  const attachBtn = shadow.getElementById("btn-attach");
  const fileInput = shadow.getElementById("file-input");
  const attachmentsBar = shadow.getElementById("attachments-bar");
  const selectionBtn = shadow.getElementById("btn-selection");
  const selectionTags = shadow.getElementById("selection-tags");

  const cfgBaseUrl = shadow.getElementById("cfg-base-url");
  const cfgApiKey = shadow.getElementById("cfg-api-key");
  const cfgModel = shadow.getElementById("cfg-model");
  const cfgMcpToken = shadow.getElementById("cfg-mcp-token");
  const cfgFastMode = shadow.getElementById("cfg-fast-mode");
  const toggleKeyBtn = shadow.getElementById("btn-toggle-key");

  let chatHistory = [];
  let uiMessages = [];
  let pendingAttachments = [];
  let attachedSelection = null;

  function setAttachedSelection(selection) {
    attachedSelection = selection;
    selectionTags.replaceChildren();
    selectionTags.classList.toggle("has-items", Boolean(selection));
    for (const layer of selection?.layers || []) {
      const tag = document.createElement("button");
      tag.type = "button";
      tag.className = "icon-btn";
      tag.textContent = `${layer.name} ×`;
      tag.setAttribute("aria-label", `移除选区：${layer.name}`);
      tag.addEventListener("click", () => {
        const layers = attachedSelection.layers.filter(({ id }) => id !== layer.id);
        setAttachedSelection(layers.length ? { ...attachedSelection, layers } : null);
      });
      selectionTags.appendChild(tag);
    }
  }

  selectionBtn.addEventListener("click", async () => {
    const pageId = new URLSearchParams(window.location.search).get("page-id")
      || new URLSearchParams(window.location.hash.split("?")[1]).get("page-id");
    selectionBtn.disabled = true;
    sendBtn.disabled = !activeController;
    try {
      const response = await fetch("/api/selection", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pageId, mcpToken: cfgMcpToken.value.trim() }),
      });
      const selection = await response.json();
      if (!response.ok) throw new Error(selection.error);
      const previous = attachedSelection?.pageId === selection.pageId ? attachedSelection.layers : [];
      const layersById = new Map(previous.map((layer) => [layer.id, layer]));
      for (const layer of selection.layers) layersById.set(layer.id, layer);
      const layers = [...layersById.values()];
      setAttachedSelection({ pageId: selection.pageId, layers });
      inputEl.focus();
    } catch (error) {
      appendNode("msg error", error.message || "无法加入选区。");
    } finally {
      selectionBtn.disabled = false;
      sendBtn.disabled = false;
    }
  });
  let attSeq = 1;
  let activeController = null;
  let activeReader = null;
  let isComposing = false;
  let lastCompositionEndAt = 0;

  function sanitizeHistoryForStorage(items) {
    return items.slice(-20).map((m) => {
      if (typeof m.content === "string") {
        return {
          role: m.role,
          content: m.content.length > 12000 ? `${m.content.slice(0, 12000)}\n...[已截断]` : m.content,
        };
      }
      if (Array.isArray(m.content)) {
        const textParts = m.content
          .filter((p) => p.type === "text" && p.text)
          .map((p) => p.text);
        const imgCount = m.content.filter((p) => p.type === "image_url").length;
        if (imgCount > 0) {
          textParts.push(`[已发送 ${imgCount} 张历史图片]`);
        }
        const joined = textParts.join("\n");
        return {
          role: m.role,
          content: joined.length > 12000 ? `${joined.slice(0, 12000)}\n...[已截断]` : joined,
        };
      }
      return m;
    });
  }

  function saveHistory() {
    let savedUi = uiMessages.slice(-30);
    let savedChat = sanitizeHistoryForStorage(chatHistory);
    while (savedUi.length > 0 || savedChat.length > 0) {
      try {
        localStorage.setItem(
          HISTORY_KEY,
          JSON.stringify({ uiMessages: savedUi, chatHistory: savedChat })
        );
        return;
      } catch {
        savedUi = savedUi.slice(1);
        savedChat = savedChat.slice(1);
      }
    }
  }

  function loadHistory() {
    let data = null;
    try {
      data = JSON.parse(localStorage.getItem(HISTORY_KEY) || "null");
    } catch {}
    if (!data || !Array.isArray(data.uiMessages) || data.uiMessages.length === 0) {
      return;
    }
    chatHistory = Array.isArray(data.chatHistory) ? data.chatHistory : [];
    uiMessages = data.uiMessages;
    for (const item of uiMessages) {
      appendNode(item.cls, item.text);
    }
  }

  function loadConfig() {
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    } catch {}
    cfgBaseUrl.value = saved.baseUrl || "https://api.xiaomimimo.com/v1";
    cfgApiKey.value = saved.apiKey || "";
    cfgModel.value = saved.model || "mimo-v2.6-flash";
    cfgMcpToken.value = saved.mcpToken || DEFAULT_MCP_TOKEN;
    cfgFastMode.checked = saved.fastMode !== false;
    if (!cfgApiKey.value) {
      configBox.classList.add("open");
    }
  }

  function saveConfig() {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        baseUrl: cfgBaseUrl.value.trim(),
        apiKey: cfgApiKey.value.trim(),
        model: cfgModel.value.trim(),
        mcpToken: cfgMcpToken.value.trim(),
        fastMode: cfgFastMode.checked,
      })
    );
  }

  for (const el of [cfgBaseUrl, cfgApiKey, cfgModel, cfgMcpToken]) {
    el.addEventListener("input", saveConfig);
  }
  cfgFastMode.addEventListener("change", saveConfig);

  shadow.getElementById("btn-config").addEventListener("click", () => {
    configBox.classList.toggle("open");
  });

  toggleKeyBtn.addEventListener("click", () => {
    const hidden = cfgApiKey.type === "password";
    cfgApiKey.type = hidden ? "text" : "password";
    toggleKeyBtn.textContent = hidden ? "隐藏" : "显示";
  });

  function setPanelOpen(open) {
    panel.hidden = !open;
    launcher.setAttribute("aria-expanded", String(open));
    launcher.title = open ? "收起原型助手" : "打开原型助手";
  }

  shadow.getElementById("btn-min").addEventListener("click", () => {
    setPanelOpen(false);
    launcher.focus();
  });

  launcher.addEventListener("click", () => setPanelOpen(panel.hidden));

  shadow.getElementById("btn-clear").addEventListener("click", () => {
    setAttachedSelection(null);
    if (activeController) {
      activeController.abort();
      activeReader?.cancel().catch(() => {});
      activeController = null;
      activeReader = null;
      setGenerating(false);
    }
    chatHistory = [];
    uiMessages = [];
    localStorage.removeItem(HISTORY_KEY);
    messagesEl.innerHTML = "";
    messagesEl.appendChild(emptyState);
    emptyState.style.display = "block";
  });

  // Enable dragging the panel by its header bar
  const dragHandle = shadow.getElementById("drag-handle");
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let startLeft = 0;
  let startTop = 0;

  dragHandle.addEventListener("mousedown", (e) => {
    if (e.target.closest("button")) {
      return;
    }
    dragging = true;
    const rect = host.getBoundingClientRect();
    host.style.right = "auto";
    host.style.bottom = "auto";
    host.style.left = `${rect.left}px`;
    host.style.top = `${rect.top}px`;
    startX = e.clientX;
    startY = e.clientY;
    startLeft = rect.left;
    startTop = rect.top;
    e.preventDefault();
  });

  window.addEventListener("mousemove", (e) => {
    if (!dragging) {
      return;
    }
    const maxLeft = Math.max(8, window.innerWidth - host.offsetWidth - 8);
    const maxTop = Math.max(8, window.innerHeight - host.offsetHeight - 8);
    const nextLeft = Math.min(maxLeft, Math.max(8, startLeft + (e.clientX - startX)));
    const nextTop = Math.min(maxTop, Math.max(8, startTop + (e.clientY - startY)));
    host.style.left = `${nextLeft}px`;
    host.style.top = `${nextTop}px`;
  });

  window.addEventListener("mouseup", () => {
    dragging = false;
  });

  function appendNode(cls, text) {
    emptyState.style.display = "none";
    const div = document.createElement("div");
    div.className = cls;
    div.textContent = text;
    messagesEl.appendChild(div);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return div;
  }

  function setGenerating(running) {
    if (running) {
      sendBtn.textContent = "停止";
      sendBtn.classList.add("stop");
    } else {
      sendBtn.textContent = "发送";
      sendBtn.classList.remove("stop");
    }
  }

  async function sendMessage(overrideText) {
    if (activeController) {
      activeController.abort();
      activeReader?.cancel().catch(() => {});
      activeController = null;
      activeReader = null;
      setGenerating(false);
      return;
    }

    if (selectionBtn.disabled) return;

    const text = (overrideText ?? inputEl.value).trim();
    if (!text && pendingAttachments.length === 0) {
      return;
    }

    if (pendingAttachments.some((a) => a.parsing)) {
      appendNode("msg error", "文档仍在解析中，请稍候 1 秒再发送。");
      return;
    }

    const validAttachments = pendingAttachments.filter((a) => !a.error);
    if (!text && validAttachments.length === 0) {
      return;
    }

    const config = {
      baseUrl: cfgBaseUrl.value.trim(),
      apiKey: cfgApiKey.value.trim(),
      model: cfgModel.value.trim(),
      mcpToken: cfgMcpToken.value.trim(),
      fastMode: cfgFastMode.checked,
    };

    if (!config.baseUrl || !config.apiKey || !config.model || !config.mcpToken) {
      configBox.classList.add("open");
      appendNode("msg error", "请先在「配置」中填写 API Base URL、API Key、Model 和 MCP Token。");
      return;
    }

    if (!overrideText) {
      inputEl.value = "";
    }

    const docAttachments = validAttachments.filter((a) => a.kind === "doc");
    const imgAttachments = validAttachments.filter((a) => a.kind === "image");

    const displayTags = validAttachments.map((a) =>
      a.kind === "image" ? `[图片] ${a.name}` : `[文档] ${a.name} (${a.chars}字)`
    );
    const selection = attachedSelection && {
      pageId: attachedSelection.pageId,
      ids: attachedSelection.layers.map(({ id }) => id),
    };
    const selectionLabel = attachedSelection?.layers.map(({ name }) => name).join("、");
    const displayMsg = [text, selectionLabel && `[选区] ${selectionLabel}`, ...displayTags].filter(Boolean).join("\n");
    appendNode("msg user", displayMsg);
    uiMessages.push({ cls: "msg user", text: displayMsg });

    const docTextBlocks = docAttachments.map(
      (d) => `【参考文档: ${d.name}】\n${d.text}`
    );
    const combinedText = [
      text || (imgAttachments.length > 0 ? "请参考我上传的图片绘制原型。" : "请根据以下参考文档绘制原型。"),
      ...docTextBlocks,
    ].join("\n\n");

    const messageContent =
      imgAttachments.length > 0
        ? [
            { type: "text", text: combinedText },
            ...imgAttachments.map((img) => ({
              type: "image_url",
              image_url: { url: img.dataUrl },
            })),
          ]
        : combinedText;

    chatHistory.push({ role: "user", content: messageContent });
    saveHistory();
    pendingAttachments = [];
    renderAttachments();

    const statusEl = appendNode("tool-log", "正在连接模型与 Penpot MCP...");
    let baseStatusText = "正在连接模型与 Penpot MCP...";
    let statusStartedAt = Date.now();
    const statusTimer = setInterval(() => {
      const sec = Math.floor((Date.now() - statusStartedAt) / 1000);
      if (sec > 0) {
        statusEl.textContent = `${baseStatusText} ${sec}s`;
      }
    }, 1000);

    activeController = new AbortController();
    setGenerating(true);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: chatHistory, config, selection,
          pageId: new URLSearchParams(window.location.search).get("page-id")
            || new URLSearchParams(window.location.hash.split("?")[1]).get("page-id"),
        }),
        signal: activeController.signal,
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `HTTP ${res.status}`);
      }

      const reader = res.body.getReader();
      activeReader = reader;
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split("\n\n");
        buffer = frames.pop() || "";

        for (const frame of frames) {
          const line = frame.split("\n").find((l) => l.startsWith("data:"));
          if (!line) {
            continue;
          }
          const evt = JSON.parse(line.slice(5).trim());
          if (evt.type === "status") {
            baseStatusText = evt.message;
            statusStartedAt = Date.now();
            statusEl.textContent = evt.message;
          } else if (evt.type === "tool_start") {
            appendNode("tool-log", `正在${evt.name}...`);
          } else if (evt.type === "tool_end") {
            const secStr =
              typeof evt.durationMs === "number"
                ? ` (${(evt.durationMs / 1000).toFixed(1)}s)`
                : "";
            appendNode("tool-log", `${evt.name} ${evt.ok ? "完成 ✓" : "失败 ✗"}${secStr}`);
          } else if (evt.type === "assistant") {
            clearInterval(statusTimer);
            statusEl.remove();
            appendNode("msg assistant", evt.content);
            uiMessages.push({ cls: "msg assistant", text: evt.content });
            chatHistory.push({ role: "assistant", content: evt.content });
            saveHistory();
          } else if (evt.type === "error") {
            clearInterval(statusTimer);
            statusEl.remove();
            appendNode("msg error", evt.message);
          }
        }
      }
    } catch (err) {
      if (err.name === "AbortError") {
        statusEl.textContent = "已停止生成。";
      } else {
        statusEl.remove();
        appendNode("msg error", `请求失败: ${err.message}`);
      }
    } finally {
      clearInterval(statusTimer);
      activeController = null;
      activeReader = null;
      setGenerating(false);
    }
  }

  function renderAttachments() {
    attachmentsBar.innerHTML = "";
    if (pendingAttachments.length === 0) {
      attachmentsBar.classList.remove("has-items");
      return;
    }
    attachmentsBar.classList.add("has-items");
    for (const att of pendingAttachments) {
      const chip = document.createElement("div");
      chip.className = `att-chip${att.error ? " error" : ""}`;
      if (att.kind === "image" && att.dataUrl) {
        const img = document.createElement("img");
        img.className = "att-thumb";
        img.src = att.dataUrl;
        chip.appendChild(img);
      }
      const label = document.createElement("span");
      label.className = "att-name";
      if (att.parsing) {
        label.textContent = `${att.name} (解析中...)`;
      } else if (att.error) {
        label.textContent = `${att.name} (失败)`;
        label.title = att.error;
      } else if (att.kind === "doc") {
        label.textContent = `${att.name} (${att.chars}字)`;
      } else {
        label.textContent = att.name;
      }
      chip.appendChild(label);

      const rm = document.createElement("button");
      rm.className = "att-remove";
      rm.type = "button";
      rm.textContent = "×";
      rm.addEventListener("click", () => {
        pendingAttachments = pendingAttachments.filter((item) => item.id !== att.id);
        renderAttachments();
      });
      chip.appendChild(rm);
      attachmentsBar.appendChild(chip);
    }
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("读取文件失败"));
      reader.readAsDataURL(file);
    });
  }

  async function compressImageFile(file) {
    const rawUrl = await readFileAsDataUrl(file);
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const maxSide = 1600;
        const needResize = img.width > maxSide || img.height > maxSide;
        const needShrink = file.size > 1.5 * 1024 * 1024;
        if (!needResize && !needShrink) {
          resolve(rawUrl);
          return;
        }
        const scale = needResize ? maxSide / Math.max(img.width, img.height) : 1;
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.85));
      };
      img.onerror = () => resolve(rawUrl);
      img.src = rawUrl;
    });
  }

  async function addFiles(fileList) {
    for (const file of Array.from(fileList || [])) {
      const id = attSeq++;
      const lower = (file.name || "").toLowerCase();

      if (file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/.test(lower)) {
        const item = { id, kind: "image", name: file.name || "screenshot.png", parsing: true };
        pendingAttachments.push(item);
        renderAttachments();
        try {
          item.dataUrl = await compressImageFile(file);
          item.parsing = false;
        } catch (err) {
          item.parsing = false;
          item.error = err.message;
        }
        renderAttachments();
        continue;
      }

      if (/\.(md|txt|json|csv|html?)$/.test(lower) || file.type.startsWith("text/")) {
        const item = { id, kind: "doc", name: file.name, parsing: true };
        pendingAttachments.push(item);
        renderAttachments();
        try {
          let txt = await file.text();
          if (txt.length > 40000) {
            txt = `${txt.slice(0, 40000)}\n...[文档过长已截断]`;
          }
          item.text = txt;
          item.chars = txt.length;
          item.parsing = false;
        } catch (err) {
          item.parsing = false;
          item.error = err.message;
        }
        renderAttachments();
        continue;
      }

      if (/\.(docx?|rtf|pdf)$/.test(lower)) {
        const item = { id, kind: "doc", name: file.name, parsing: true };
        pendingAttachments.push(item);
        renderAttachments();
        try {
          const dataUrl = await readFileAsDataUrl(file);
          const res = await fetch("/api/parse-file", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: file.name, dataBase64: dataUrl }),
          });
          const data = await res.json();
          if (!res.ok) {
            throw new Error(data.error || `HTTP ${res.status}`);
          }
          item.text = data.text;
          item.chars = data.chars;
          item.parsing = false;
        } catch (err) {
          item.parsing = false;
          item.error = err.message;
        }
        renderAttachments();
        continue;
      }

      appendNode("msg error", `暂不支持该文件格式: ${file.name}`);
    }
  }

  attachBtn.addEventListener("click", () => {
    fileInput.value = "";
    fileInput.click();
  });
  fileInput.addEventListener("change", () => {
    addFiles(fileInput.files);
  });
  inputEl.addEventListener("paste", (e) => {
    const items = e.clipboardData?.items;
    if (!items) {
      return;
    }
    const imgs = [];
    for (const item of items) {
      if (item.type.startsWith("image/")) {
        const f = item.getAsFile();
        if (f) {
          imgs.push(f);
        }
      }
    }
    if (imgs.length > 0) {
      e.preventDefault();
      addFiles(imgs);
    }
  });

  sendBtn.addEventListener("click", () => sendMessage());
  inputEl.addEventListener("compositionstart", () => {
    isComposing = true;
  });
  inputEl.addEventListener("compositionend", () => {
    isComposing = false;
    lastCompositionEndAt = Date.now();
  });
  inputEl.addEventListener("keydown", (e) => {
    if (
      e.isComposing ||
      isComposing ||
      e.keyCode === 229 ||
      Date.now() - lastCompositionEndAt < 200
    ) {
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });

  shadow.querySelectorAll(".quick-btn").forEach((btn) => {
    btn.addEventListener("click", () => sendMessage(btn.dataset.prompt));
  });

  loadConfig();
  loadHistory();
})();
