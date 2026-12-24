const $ = id => document.getElementById(id);
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

const GEMINI_MODELS = ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"];
const SMART_PROMPT = "Ты сверхинтеллектуальный, точный и честный ИИ-помощник MOGALKA AI. Сначала проанализируй задачу и проверь логику, затем отвечай по делу на грамотном русском языке без калек с английского. Если не уверен в факте — честно скажи.";

const modeNames = Object.keys(CONFIG.modes);
let settings = load("ai_settings", { key: "", model: GEMINI_MODELS[0], mode: modeNames[0], prompt: SMART_PROMPT, snow: true });
if (!GEMINI_MODELS.includes(settings.model)) settings.model = GEMINI_MODELS[0];
if (settings.snow === undefined) settings.snow = true;

let chats = load("ai_chats", []);
let current = chats[0]?.id, files = [], controller = null;

const save = () => store("ai_chats", chats.map(c => ({ ...c, messages: c.messages.map(({ images, ...m }) => m) })));
const chat = () => chats.find(c => c.id === current);

document.title = $("name").textContent = CONFIG.name;
$("desc").textContent = CONFIG.description;
$("ver").textContent = "Версия 1.2.1 (Google Gemini). Ключ хранится только в браузере.";

const canvas = $("snow"), ctx = canvas.getContext("2d");
let flakes = [];
function initSnow() {
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  flakes = Array.from({ length: 40 }, () => ({
    x: Math.random() * canvas.width,
    y: Math.random() * canvas.height,
    r: Math.random() * 2.5 + 1,
    s: Math.random() * 1 + 0.4,
    d: Math.random() * 0.5 - 0.25
  }));
}
function drawSnow() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (settings.snow) {
    ctx.fillStyle = "rgba(255, 255, 255, 0.65)";
    ctx.beginPath();
    for (const f of flakes) {
      ctx.moveTo(f.x, f.y);
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      f.y += f.s;
      f.x += f.d;
      if (f.y > canvas.height) { f.y = -5; f.x = Math.random() * canvas.width; }
    }
    ctx.fill();
  }
  requestAnimationFrame(drawSnow);
}
window.addEventListener("resize", initSnow);
initSnow();
drawSnow();

function renderList() {
  $("list").replaceChildren(...chats.map(c => {
    const row = document.createElement("div");
    row.className = "chat" + (c.id === current ? " on" : "");
    const open = document.createElement("button"), del = document.createElement("button");
    open.textContent = c.title;
    open.onclick = () => { current = c.id; $("side").classList.remove("open"); render(); };
    del.textContent = "✕";
    del.onclick = () => {
      if (!confirm("Удалить чат?")) return;
      if (c.id === current) controller?.abort();
      chats = chats.filter(x => x !== c);
      if (c.id === current) current = chats[0]?.id;
      save(); render();
    };
    row.append(open, del);
    return row;
  }));
}

function fill(body, m) {
  if (m.role === "user") {
    body.textContent = m.content + (m.attached ? "\n📎 " + m.attached : "");
    (m.images || []).forEach(src => { const i = new Image(); i.src = src; body.append(i); });
    return;
  }
  body.innerHTML = DOMPurify.sanitize(marked.parse(m.content || "…"), { FORBID_TAGS: ["img", "style", "form", "input"] });
  body.querySelectorAll("pre code").forEach(code => {
    hljs.highlightElement(code);
    const b = document.createElement("button");
    b.className = "copy";
    b.textContent = "Копировать";
    b.onclick = () => navigator.clipboard.writeText(code.textContent).then(() => b.textContent = "Скопировано");
    code.parentElement.append(b);
  });
}

function render() {
  renderList();
  const list = chat()?.messages || [];
  $("msgs").replaceChildren(...list.map(m => {
    const el = document.createElement("div"), body = document.createElement("div");
    el.className = "msg " + m.role;
    body.className = "body";
    fill(body, m);
    el.append(body);
    return el;
  }));
  if (!list.length) $("msgs").innerHTML = '<div class="empty">🎄 С наступающим! Чем помочь?<span>Напиши задачу, идею для ролика или любой вопрос</span></div>';
  $("msgs").scrollTop = $("msgs").scrollHeight;
}

function buildGeminiContents(list) {
  const contents = [];
  const recent = list.filter(m => !m.error && (m.content || m.images?.length)).slice(-8);
  for (const m of recent) {
    const parts = [];
    const txt = m.role === "user" ? (m.content + (m.fileText || "")).trim() : m.content.trim();
    if (txt) parts.push({ text: txt });
    if (m.images?.length) {
      for (const dataUrl of m.images.slice(0, 3)) {
        const [meta, base64] = dataUrl.split(",");
        const mimeType = meta.match(/data:(.*?);/)?.[1] || "image/jpeg";
        parts.push({ inline_data: { mime_type: mimeType, data: base64 } });
      }
    }
    if (parts.length) {
      contents.push({ role: m.role === "user" ? "user" : "model", parts });
    }
  }
  return contents;
}

async function send() {
  if (controller) return controller.abort();
  const text = $("input").value.trim();
  if (!text && !files.length) return;
  if (!settings.key) return openSettings();

  if (!chat()) {
    current = Date.now();
    chats.unshift({ id: current, title: (text || files[0].name).slice(0, 40), messages: [] });
  }
  const c = chat();
  const images = files.filter(f => f.image).map(f => f.data);
  c.messages.push({
    role: "user",
    content: text,
    images,
    attached: files.map(f => f.name).join(", "),
    fileText: files.filter(f => !f.image).map(f => "\n\nФайл " + f.name + ":\n" + f.data).join("")
  });

  const contents = buildGeminiContents(c.messages);
  const answer = { role: "assistant", content: "" };
  c.messages.push(answer);
  $("input").value = ""; $("input").style.height = ""; files = []; showFiles();
  save(); render();

  controller = new AbortController();
  $("send").textContent = "Стоп";
  const box = $("msgs"), body = box.lastElementChild?.querySelector(".body");

  try {
    const host = ["generativelanguage", "googleapis", "com"].join(".");
    const path = ["v1beta", "models", encodeURIComponent(settings.model) + ":generateContent"].join("/");
    const url = "https://" + host + "/" + path + "?key=" + encodeURIComponent(settings.key);

    const res = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: settings.prompt }] },
        contents
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || "Ошибка " + res.status);
    answer.content = data.candidates?.[0]?.content?.parts?.map(p => p.text).join("") || "Пустой ответ от ИИ.";
  } catch (e) {
    answer.error = true;
    answer.content = e.name === "AbortError" ? "*Остановлено*" : "**Ошибка:** " + e.message;
  }

  controller = null;
  $("send").textContent = "Отправить";
  save();
  if (body) fill(body, answer);
  box.scrollTop = box.scrollHeight;
}

function showFiles() {
  $("files").replaceChildren(...files.map(f => {
    const b = document.createElement("button");
    b.textContent = f.name + " ✕";
    b.onclick = () => { files = files.filter(x => x !== f); showFiles(); };
    return b;
  }));
}

async function shrink(file) {
  const img = await createImageBitmap(file), k = Math.min(1, 1280 / Math.max(img.width, img.height));
  const cv = document.createElement("canvas");
  cv.width = img.width * k; cv.height = img.height * k;
  cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
  return cv.toDataURL("image/jpeg", 0.85);
}

$("file").onchange = async e => {
  for (const f of e.target.files) {
    const image = f.type.startsWith("image/");
    try {
      if (!image && f.size > 30000) { alert(f.name + ": файл больше 30 КБ"); continue; }
      files.push({ name: f.name, image, data: image ? await shrink(f) : await f.text() });
    } catch { alert("Не удалось открыть " + f.name); }
  }
  e.target.value = "";
  showFiles();
};

function options(select, list, value) {
  select.replaceChildren(...[...new Set([...list, value])].map(v => new Option(v, v)));
  select.value = value;
}

function openSettings() {
  $("key").value = settings.key;
  $("key").placeholder = "AQ.Ab8... или AIza...";
  $("prompt").value = settings.prompt;
  $("snowToggle").checked = settings.snow;
  options($("model"), GEMINI_MODELS, settings.model);
  options($("mode"), modeNames, settings.mode);
  $("set").showModal();
}

$("openSet").onclick = openSettings;
$("close").onclick = () => $("set").close();
$("mode").onchange = () => $("prompt").value = CONFIG.modes[$("mode").value];
$("save").onclick = () => {
  settings = { key: $("key").value.trim(), model: $("model").value, mode: $("mode").value, prompt: $("prompt").value, snow: $("snowToggle").checked };
  store("ai_settings", settings);
  $("set").close();
};
$("new").onclick = () => { current = null; $("side").classList.remove("open"); render(); };
$("menu").onclick = e => { e.stopPropagation(); $("side").classList.toggle("open"); };
document.querySelector("main").onclick = () => $("side").classList.remove("open");
$("send").onclick = send;
$("input").oninput = e => { e.target.style.height = ""; e.target.style.height = e.target.scrollHeight + 2 + "px"; };
$("input").onkeydown = e => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !matchMedia("(pointer: coarse)").matches) {
    e.preventDefault();
    if (!controller) send();
  }
};
render();
