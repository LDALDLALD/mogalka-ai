const $ = id => document.getElementById(id);
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { alert("Память браузера заполнена. Удалите старые чаты."); } };

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

const modeNames = Object.keys(CONFIG.modes);
let settings = load("ai_settings", { key: "", model: CONFIG.models[0], mode: modeNames[0], prompt: CONFIG.modes[modeNames[0]], snow: true });
if (settings.snow === undefined) settings.snow = true;
let chats = load("ai_chats", []);
let current = chats[0]?.id, files = [], controller = null;

const save = () => store("ai_chats", chats.map(c => ({ ...c, messages: c.messages.map(({ images, ...m }) => m) })));
const chat = () => chats.find(c => c.id === current);

document.title = $("name").textContent = CONFIG.name;
$("desc").textContent = CONFIG.description;
$("ver").textContent = "Версия " + CONFIG.version + ". Ключ хранится только в этом браузере.";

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
    del.ariaLabel = "Удалить чат";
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

const clean = t => t.replace(/<think>[\s\S]*?(<\/think>|$)/g, "");

function fill(body, m) {
  if (m.role === "user") {
    body.textContent = m.content + (m.attached ? "\n📎 " + m.attached : "");
    (m.images || []).forEach(src => { const i = new Image(); i.src = src; body.append(i); });
    return;
  }
  body.innerHTML = DOMPurify.sanitize(marked.parse(clean(m.content) || "…"), { FORBID_TAGS: ["img", "style", "form", "input"] });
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

function apiMessages(list) {
  const vision = CONFIG.visionModels.includes(settings.model);
  const lastImg = list.findLastIndex(m => m.images?.length);
  const out = [];
  let size = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (m.error) continue;
    const text = m.role === "user" ? m.content + (m.fileText || "") : clean(m.content);
    if (!text && !(vision && i === lastImg)) continue;
    size += text.length;
    if ((size > 4000 || out.length >= 6) && out.length) break;
    const content = vision && i === lastImg
      ? [{ type: "text", text: text || "Что на фото?" }, ...m.images.slice(0, 3).map(url => ({ type: "image_url", image_url: { url } }))]
      : text;
    if (text || Array.isArray(content)) out.unshift({ role: m.role, content });
  }
  return [{ role: "system", content: settings.prompt }, ...out];
}

async function fetchWithFallback(request, signal) {
  const fallbacks = [settings.model, "openai/gpt-oss-20b", "llama-3.1-8b-instant", "qwen/qwen3.8-27b", "openai/gpt-oss-120b"];
  const queue = [...new Set(fallbacks)];
  let lastErr = "Ошибка сервера";

  for (const modelName of queue) {
    const res = await fetch("https://groq.com", {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + settings.key },
      body: JSON.stringify({ model: modelName, messages: request, stream: true })
    });
    if (res.ok) return res;
    if (res.status === 429) {
      lastErr = "Все модели временно перегружены (лимит запросов в минуту). Подождите 15–20 секунд.";
      continue;
    }
    const err = await res.json().catch(() => ({}));
    lastErr = err.error?.message || "Ошибка " + res.status;
    if (res.status === 401) break;
  }
  throw new Error(lastErr);
}

async function send() {
  if (controller) return controller.abort();
  const text = $("input").value.trim();
  if (!text && !files.length) return;
  if (!settings.key) return openSettings();
  const images = files.filter(f => f.image).map(f => f.data);
  if (images.length && !CONFIG.visionModels.includes(settings.model))
    return alert("Эта модель не видит фото. Выберите в настройках: " + CONFIG.visionModels.join(", "));
  if (!chat()) {
    current = Date.now();
    chats.unshift({ id: current, title: (text || files[0].name).slice(0, 40), messages: [] });
  }
  const c = chat();
  c.messages.push({ role: "user", content: text, images, attached: files.map(f => f.name).join(", "),
    fileText: files.filter(f => !f.image).map(f => "\n\nФайл " + f.name + ":\n" + f.data).join("") });
  const request = apiMessages(c.messages);
  const answer = { role: "assistant", content: "" };
  c.messages.push(answer);
  $("input").value = ""; $("input").style.height = ""; files = []; showFiles();
  save(); render();

  controller = new AbortController();
  $("send").textContent = "Стоп";
  let frame = 0;
  const paint = () => {
    frame = 0;
    if (current !== c.id) return;
    const box = $("msgs"), body = box.lastElementChild?.querySelector(".body");
    const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    if (body) fill(body, answer);
    if (stick) box.scrollTop = box.scrollHeight;
  };
  try {
    const res = await fetchWithFallback(request, controller.signal);
    const reader = res.body.getReader(), decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.startsWith("data:") || line.includes("[DONE]")) continue;
        const data = JSON.parse(line.slice(5));
        if (data.error) throw new Error(data.error.message);
        answer.content += data.choices?.[0]?.delta?.content || "";
      }
      if (!frame) frame = requestAnimationFrame(paint);
    }
  } catch (e) {
    answer.error = true;
    answer.content += e.name === "AbortError" ? "\n\n*Остановлено*" : "\n\n**Ошибка:** " + e.message;
  }
  controller = null;
  $("send").textContent = "Отправить";
  save(); paint();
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

async function openSettings() {
  $("key").value = settings.key;
  $("prompt").value = settings.prompt;
  $("snowToggle").checked = settings.snow;
  options($("model"), CONFIG.models, settings.model);
  options($("mode"), modeNames, settings.mode);
  $("set").showModal();
  if (!settings.key) return;
  try {
    const r = await fetch("https://groq.com", { headers: { Authorization: "Bearer " + settings.key } });
const ids = (await r.json()).data.map(m => m.id).filter(id => !/whisper|tts|orpheus|guard/i.test(id));
options($("model"), [...CONFIG.models, ...ids], $("model").value);
} catch {}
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
