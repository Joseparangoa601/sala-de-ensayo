/* Sala de Ensayo · F1 voz a voz
   Micrófono → VAD local (Silero) → Azure STT (solo mientras José habla) → /chat (Haiku, streaming)
   → Azure TTS por frase → cola de audio. Interrupción si José habla encima. /corregir en paralelo. */
(() => {
"use strict";
const CFG = window.SALA_CONFIG;
const SDK = window.SpeechSDK;
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const escXml = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" }[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem("sala:" + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("sala:" + k, JSON.stringify(v)); } catch {} },
};
const now = () => performance.now();

/* ---------------- estado ---------------- */
const S = {
  session: null,
  scene: null,
  history: [],            // {role, content}
  state: "idle",          // idle | listening | hearing | thinking | speaking | paused
  level: store.get("level", "B1"),   // sin nivel elegido ni test: B1 (B2 dejaba atrás a quien empieza en A2)
  rate: store.get("rate", 0),          // % de velocidad SSML
  voices: store.get("voices", {}),     // sceneId → voz elegida
  bargeIn: store.get("bargeIn", true),
  voiceCorr: store.get("voiceCorr", true),   // la corrección también se dice en voz alta
  lastCoachText: "",
  sesion: null,           // fila de la tabla sesiones (F2)
  cefrVotes: [],
  gen: 0,                 // generación del turno: invalida audio y streams viejos
  chatCtl: null,
  turnMetrics: null,
  metrics: store.get("metrics", []),   // últimas latencias (ms)
  usage: { haikuIn: 0, haikuOut: 0, haikuCacheRead: 0, sonnetIn: 0, sonnetOut: 0, turns: 0, sttSeconds: 0, ttsChars: 0 },
  availableVoices: null,
};
let sb = null;

/* ---------------- UI helpers ---------------- */
const icon = (n) => `<svg class="ii" aria-hidden="true"><use href="#i-${n}"/></svg>`;
window.IC = { play: icon("play"), mic: icon("mic"), bell: icon("bell"), pen: icon("pen"), loop: icon("loop"), trash: icon("trash") };
// Botón atrás del teléfono (UX-36). La app no tiene historial propio: sin esto, «atrás» en Android cerraba la app
// instalada y en la prueba volvía a la landing perdiendo la evaluación. Se deja una sola entrada «guardia» en el
// historial mientras haya a dónde volver dentro de la app; «atrás» hace lo mismo que el botón «‹» de la pantalla.
// En Hoy (o en el login) no hay guardia: «atrás» sale de la app, como espera Android.
let atrasArmado = false, ignorarPop = false, saliendo = false;   // saliendo: la página se va a recargar y history.back() lo cancelaría
const pantallaVisible = () => document.querySelector(".screen:not([hidden])")?.id;
const hoyActivo = () => document.querySelector('.tabbar [data-tab="hoy"]')?.getAttribute("aria-current") === "page";
function hayAtras() {
  const v = pantallaVisible();
  return ["talk", "study", "review", "recap"].includes(v) || (v === "home" && !hoyActivo());
}
function armarAtras() {
  setTimeout(() => {
    if (saliendo) return;
    if (atrasArmado && !hayAtras()) {   // volviste a Hoy con el botón de la app: se retira la guardia, así «atrás» sale
      atrasArmado = false; ignorarPop = true;
      try { history.back(); } catch { ignorarPop = false; }
      return;
    }
    if (atrasArmado || !hayAtras()) return;
    try { history.pushState({ sala: 1 }, ""); atrasArmado = true; } catch {}
  }, 0);
}
addEventListener("popstate", () => {
  if (ignorarPop) { ignorarPop = false; return; }
  atrasArmado = false;
  const v = pantallaVisible();
  const clic = (sel) => { const b = document.querySelector(sel); if (b && !b.hidden && !b.disabled && b.offsetParent !== null) { b.click(); return true; } return false; };
  if (v === "study" && store.get("forzarClave", false)) { armarAtras(); return; }   // «Crea tu contraseña»: el enlace del correo sirve una sola vez
  if (v === "talk") clic("#backBtn");
  else if (v === "study") clic("#studyBack");
  else if (v === "review") clic("#reviewBack");
  else if (v === "recap") { if (!S.prueba) clic("#rcDone"); }   // en la prueba, «atrás» no borra la evaluación ni el informe sin enviar
  else if (v === "home" && !hoyActivo()) document.querySelector('.tabbar [data-tab="hoy"]')?.click();
  armarAtras();
});

function show(id) {
  const antes = document.activeElement;
  for (const el of document.querySelectorAll(".screen")) el.hidden = el.id !== id;
  armarAtras();
  // El foco no se queda en un botón que ya no se ve: pasa al título de la pantalla nueva (lector de pantalla y teclado)
  if (!antes || antes === document.body || antes.closest("[hidden]")) {
    const t = document.getElementById(id)?.querySelector('h1, [role="heading"][aria-level="1"]');
    if (t) { if (!t.hasAttribute("tabindex")) t.setAttribute("tabindex", "-1"); t.focus({ preventScroll: true }); }
  }
}
// Lo que está en inglés se marca como inglés: el lector de pantalla lo pronuncia en inglés (WCAG 3.1.2)
const EN_SEL = ".bubble, .en, .ins, .alt, .fixed, .del, .live, .pwords, .tline, .dict";
function marcarIngles(raiz) {
  if (raiz.nodeType !== 1) return;
  if (raiz.matches(EN_SEL) && !raiz.lang) raiz.lang = "en";
  for (const el of raiz.querySelectorAll(EN_SEL)) if (!el.lang) el.lang = "en";
}
new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) marcarIngles(n); }).observe(document.documentElement, { childList: true, subtree: true });
// Dice una sola línea al lector de pantalla
function anuncia(txt) { const p = $("#anuncio"); p.textContent = ""; setTimeout(() => { p.textContent = txt; }, 60); }
function setState(st, caption) {
  S.state = st;
  const orb = $("#orb");
  const noMic = st === "listening" && !vadNode;   // sesión escrita: la app no está oyendo
  const conPartes = st === "listening" && turno.partes.length > 0;
  orb.dataset.state = noMic ? "idle" : st;
  // «Pensando» es solo la respuesta del personaje: abrir el micrófono y evaluar tienen su propio nombre
  const label = noMic ? "Escribe abajo o toca para hablar"
    : st === "thinking" ? (S.pruebaCerrando ? "Preparando tu evaluación…" : preparing ? "Preparando…" : "Pensando")
    : ({ idle: "Toca para empezar", listening: "Tu turno: habla", hearing: "Te escucho…", speaking: "Habla " + primerNombre(), paused: "En pausa" }[st] || st);
  $("#stateLabel").textContent = label;
  orb.setAttribute("aria-label", conPartes || st === "hearing" ? "Terminar mi turno" : noMic ? "Activar el micrófono" : ({ idle: "Empezar a hablar", listening: "Escuchando", thinking: label, speaking: "Interrumpir al personaje", paused: "Continuar la conversación" }[st] || st));
  if (caption !== undefined) $("#live").textContent = caption;
  $("#pauseBtn").textContent = st === "paused" ? "Continuar" : "Pausa";
  // Sin sesión de voz no hay nada que pausar; sin pase no hay «Continuar»; abriendo el micrófono la escena aún no empieza
  $("#pauseBtn").hidden = st === "idle" || noMic || !!S.sinPase || (preparing && !S.history.length);
  $("#endBtn").hidden = st === "idle" || !!S.prueba;   // en la prueba la única salida es la de arriba
  $("#listoBtn").hidden = !(st === "hearing" || conPartes);
  const abierta = S.history.length > 0;
  $("#backBtn").textContent = !S.prueba ? "‹" : abierta ? "‹ Terminar" : "‹ Salir";
  $("#backBtn").setAttribute("aria-label", S.prueba ? (abierta ? "Terminar la prueba" : "Salir de la prueba") : abierta ? "Terminar la práctica" : "Volver");
  // Prueba sin empezar: solo la tarjeta de la pregunta. Con texto escrito la caja sigue a la vista
  document.body.classList.toggle("pre", !!S.prueba && st === "idle" && !abierta && !$("#typeBox").value.trim());
  if (conPartes) { $("#stateLabel").textContent = "Sigue o toca Listo"; $("#live").textContent = turno.partes.join(" "); }
  else if (st === "hearing" && modoManual()) $("#stateLabel").textContent = "Te escucho… toca Listo al terminar";
  if (st === "listening" && S.cookiesPend) { S.cookiesPend = false; avisoCookiesPrueba(); }
  if (st === "listening" && S.pruebaFin && !S.turnoFallido && !S.pruebaCerrando) { S.pruebaCerrando = true; setTimeout(terminarPrueba, 900); }
}
const primerNombre = () => String(S.scene?.name || "el personaje").split(" ")[0];
// iPhone: con el teclado abierto la altura útil es la del viewport visual, no la de la pantalla
function fitViewport() {
  const vv = window.visualViewport;
  if (!vv || vv.scale > 1.05) return;
  document.documentElement.style.setProperty("--app-h", Math.round(vv.height) + "px");
  const teclado = window.innerHeight - vv.height > 120;
  if (teclado && !document.body.classList.contains("kb")) requestAnimationFrame(() => $("#pruebaPregunta")?.scrollIntoView({ block: "start" }));   // la pregunta queda sobre el teclado
  document.body.classList.toggle("kb", teclado);
  if (window.scrollY) window.scrollTo(0, 0);
}
// ms: se cierra solo (consejos); los fallos se quedan hasta resolverse
let noticeT = 0;
function notice(msg, kind = "warn", ms = 0) {
  // Con el pase agotado o vencido, ese aviso manda: ningún aviso informativo lo tapa
  if (S.sinPase && msg && kind === "info") return;
  clearTimeout(noticeT);
  const n = $("#notice");
  n.textContent = msg || "";
  n.dataset.kind = kind;
  if (msg && kind !== "info") window.Fallos?.aviso(msg);
  const m = $("#logWrap"), alFinal = m.scrollHeight - m.scrollTop - m.clientHeight < 40;
  n.hidden = !msg;
  if (msg && alFinal && S.history.length) scrollLog();   // el aviso le quita alto al chat: lo último sigue a la vista
  if (msg && ms) noticeT = setTimeout(() => { if (n.textContent === msg) n.hidden = true; }, ms);
}
// Cada personaje conserva su color: la inicial y el tono salen de su nombre
function avatar(name, cls = "") {
  const n = String(name || "?").trim() || "?";
  let h = 0; for (const c of n) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `<span class="av av${h % 4} ${cls}" aria-hidden="true">${esc(n[0].toUpperCase())}</span>`;
}
function addBubble(role, text) {
  const el = document.createElement("div");
  el.className = "msg " + (role === "user" ? "me" : "char");
  el.innerHTML = `<span class="lbl">${role === "user" ? "Tú" : avatar(S.scene.name, "xs") + esc(S.scene.name)}</span><div class="bubble"></div>`;
  el.querySelector(".bubble").textContent = text;
  $("#log").appendChild(el);
  scrollLog();
  return el;
}
// Ayudas bajo cada frase del personaje. En el simulacro solo se puede pedir que repita, como en una entrevista real.
// es: la traducción ya se conoce (la pregunta de la prueba) y se muestra sin pedirla
function addAyudas(el, texto, es) {
  if (!texto || el.querySelector(".char-acts")) return;
  const acts = document.createElement("div"); acts.className = "char-acts";
  el.querySelector(".bubble").after(acts);
  const oir = (label, rate, aria) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "replay"; b.innerHTML = IC.play + label; b.setAttribute("aria-label", aria);
    b.onclick = () => repetirFrase(texto, rate);
    acts.appendChild(b);
  };
  oir("Repetir", undefined, "Repetir esta frase");
  if (S.scene?.prep) return;
  oir("Lento", LENTO, "Repetir esta frase más lento");
  if (es) { const p = document.createElement("p"); p.className = "trad-es"; p.lang = "es"; p.textContent = es; acts.after(p); return; }
  addTraducir(el, texto, acts);
}
// Suena como una corrección: el micrófono no la toma como si la hubieras dicho tú, y se salta tocando el círculo.
let repetirHasta = 0;
function repetirFrase(texto, rate) {
  if (Date.now() < repetirHasta) return;   // otro toque mientras suena no la encola de nuevo
  repetirHasta = Date.now() + 8000 + texto.length * 150;
  unlockAudio();
  const gen = S.gen;
  S.lastCoachText = texto;
  speakItem({ coach: true, gen, text: texto, plain: texto, ssml: ssml(texto, voiceFor(S.scene), rate),
    onStart: () => { $("#live").textContent = ""; $("#stateLabel").textContent = "Repitiendo · toca el círculo para saltarla"; },
    onEnd: () => { repetirHasta = 0; } });
  player.onIdle = () => { if (gen === S.gen && S.state === "speaking") setState("listening", ""); maybeCoach(); };
}
// El personaje habla en inglés; el español solo aparece si lo pides.
function addTraducir(el, texto, acts) {
  const escena = S.scene.title, VER = "Ver en español", OCULTAR = "Ocultar español";
  const contexto = (S.history || []).filter((t) => t.content !== texto).slice(-6);   // lo dicho hasta esta frase: da el sentido
  const b = document.createElement("button");
  b.type = "button"; b.className = "replay"; b.textContent = VER; b.setAttribute("aria-expanded", "false");
  let caja = null, ocupado = false;
  const mostrar = () => { if (el === $("#log").lastElementChild) scrollLog(); else caja.scrollIntoView({ block: "nearest" }); };
  b.onclick = async () => {
    if (ocupado) return;
    if (caja) {
      caja.hidden = !caja.hidden;
      b.textContent = caja.hidden ? VER : OCULTAR; b.setAttribute("aria-expanded", String(!caja.hidden));
      if (!caja.hidden) mostrar();
      return;
    }
    ocupado = true; b.textContent = "Traduciendo…";
    try {
      const r = await fnFetch("generar", { modo: "traducir", texto, escena, contexto });
      const j = await r.json();
      if (!r.ok || !j.es) throw j;
      S.usage.sonnetIn += j.usage?.input_tokens || 0; S.usage.sonnetOut += j.usage?.output_tokens || 0;
      caja = document.createElement("p"); caja.className = "trad-es"; caja.lang = "es"; caja.textContent = j.es;
      acts.after(caja);
      b.textContent = OCULTAR; b.setAttribute("aria-expanded", "true");
      mostrar();
    } catch (e) {
      b.textContent = e?.error === "cuota_diaria" ? "Ya no hay más traducciones hoy" : e?.error === "sin_horas" ? "Sin horas en tu pase"
        : e?.error === "rate_limited" ? "Espera un momento y toca de nuevo" : "No se pudo traducir. Toca para reintentar";
    }
    ocupado = false;
  };
  acts.appendChild(b);
}
function scrollLog() { requestAnimationFrame(() => { const m = $("#logWrap"); m.scrollTop = m.scrollHeight; }); }
// Compara por palabras (sin mayúsculas ni puntuación) y marca solo lo que cambió.
const normWord = (w) => w.toLowerCase().replace(/[’]/g, "'").replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, "");
function wordDiff(a, b) {
  const A = String(a).split(/\s+/).filter(Boolean), B = String(b).split(/\s+/).filter(Boolean);
  const na = A.map(normWord), nb = B.map(normWord);
  const T = Array.from({ length: na.length + 1 }, () => new Array(nb.length + 1).fill(0));
  for (let i = na.length - 1; i >= 0; i--) for (let j = nb.length - 1; j >= 0; j--) T[i][j] = na[i] === nb[j] ? T[i + 1][j + 1] + 1 : Math.max(T[i + 1][j], T[i][j + 1]);
  const keepA = new Set(), keepB = new Set();
  for (let i = 0, j = 0; i < na.length && j < nb.length;) {
    if (na[i] === nb[j]) { keepA.add(i++); keepB.add(j++); } else if (T[i + 1][j] >= T[i][j + 1]) i++; else j++;
  }
  return {
    said: A.map((w, i) => (keepA.has(i) ? esc(w) : `<span class="del">${esc(w)}</span>`)).join(" "),
    fixed: B.map((w, i) => (keepB.has(i) ? esc(w) : `<span class="ins">${esc(w)}</span>`)).join(" "),
  };
}
// Qué tanto se parece lo que repetiste a la frase objetivo (0 a 1); «I'm» y «I am» cuentan igual.
function repeatScore(said, target) {
  const expand = (t) => t.toLowerCase().replace(/[’]/g, "'").replace(/\b(\w+)'m\b/g, "$1 am").replace(/\b(\w+)'re\b/g, "$1 are").replace(/\b(\w+)'ve\b/g, "$1 have").replace(/\b(\w+)'ll\b/g, "$1 will").replace(/\b(\w+)n't\b/g, "$1 not");
  const A = expand(said).split(/\s+/).map(normWord).filter(Boolean), B = expand(target).split(/\s+/).map(normWord).filter(Boolean);
  if (!A.length || !B.length) return 0;
  const T = Array.from({ length: A.length + 1 }, () => new Array(B.length + 1).fill(0));
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) T[i][j] = A[i] === B[j] ? T[i + 1][j + 1] + 1 : Math.max(T[i + 1][j], T[i][j + 1]);
  return T[0][0] / Math.max(A.length, B.length);
}
function proofHTML(c) {
  if (!c) return "";
  // Si estuvo bien y es larga, la versión escrita muestra dónde van las pausas y los puntos.
  const escrita = c.ok && c.better && !c.natural && String(c.better).split(/\s+/).length >= 12;
  if (c.ok && !nativoDistinto(c) && !c.tip && !escrita) return `<div class="proof good"><span class="ok">✓ Correcto</span></div>`;
  let h = `<div class="proof ${c.ok ? "good" : ""}">`;
  if (c.ok) h += `<span class="ok">✓ Correcto</span>`;
  if (escrita) h += `<div class="row"><b>Con puntos</b><span class="alt">${esc(c.better)}</span></div>`;
  if (!c.ok && c.better) h += `<div class="row"><b>Correcto</b><span class="fixed">${wordDiff(c.original, c.better).fixed}</span></div>`;
  if (c.tip) h += `<div class="tip">${esc(c.tip)}</div>`;
  if (nativoDistinto(c)) h += `<details class="mas"><summary>Más natural</summary><span class="alt">${esc(c.natural)}</span></details>`;
  return h + `</div>`;
}

/* ---------------- Supabase ---------------- */
function configured() {
  return CFG && CFG.SUPABASE_URL && !CFG.SUPABASE_URL.includes("REEMPLAZAR") && CFG.SUPABASE_ANON_KEY && !CFG.SUPABASE_ANON_KEY.includes("REEMPLAZAR");
}
async function fnFetch(name, body, signal) {
  let auth;
  if (S.pruebaToken) auth = "Prueba " + S.pruebaToken;   // conversación de prueba sin cuenta
  else {
    const { data } = await sb.auth.getSession();
    const token = data?.session?.access_token;
    if (!token) throw { code: "no_session" };
    auth = "Bearer " + token;
  }
  let r;
  try {
    r = await fetch(`${CFG.SUPABASE_URL}/functions/v1/${name}`, {
      method: body ? "POST" : "GET",
      headers: { Authorization: auth, apikey: CFG.SUPABASE_ANON_KEY, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (e) {
    if (e?.name !== "AbortError") window.Fallos?.registrar("funcion", name, navigator.onLine ? "red" : "sin_conexion", e?.message);
    throw e;
  }
  // Un 5xx es un fallo nuestro o del proveedor; los 4xx (sin horas, muy rápido, sesión vencida) son respuestas normales
  if (r.status >= 500) r.clone().json().then((j) => window.Fallos?.registrar("funcion", name, r.status, j?.error || j?.message)).catch(() => window.Fallos?.registrar("funcion", name, r.status));
  return r;
}

/* ---------------- Azure: token, STT y TTS ---------------- */
const AZ = { token: null, region: "eastus", exp: 0, synth: null, speechCfg: null };
// Dos pedidos a la vez comparten la respuesta: la prueba tiene un tope de 3 tokens
let tokenEnCurso = null;
async function azureToken(force = false) {
  if (!force && AZ.token && Date.now() < AZ.exp) return AZ.token;
  // Con la red colgada no se espera para siempre. Si el token llega después, queda guardado para el siguiente toque
  return tokenEnCurso ||= conTope(pedirToken(), 15000, "token_tope").finally(() => { tokenEnCurso = null; });
}
async function pedirToken() {
  const r = await fnFetch("token-azure");
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    if (j.error === "sin_horas") throw { code: "sin_horas", motivo: j.motivo };
    if (j.error === "prueba_agotada") throw { code: "prueba_agotada" };
    throw { code: "azure_token", status: j.status || r.status };
  }
  const j = await r.json();
  AZ.token = j.token; AZ.region = j.region; AZ.exp = Date.now() + (j.ttlSeconds || 480) * 1000;
  if (AZ.synth) AZ.synth.authorizationToken = AZ.token;
  if (AZ.speechCfg) AZ.speechCfg.authorizationToken = AZ.token;
  return AZ.token;
}
setInterval(() => { if ((S.session || S.pruebaToken) && AZ.token && Date.now() > AZ.exp - 60_000) azureToken(true).catch(() => {}); }, 30_000);

function makeSynth() {
  const cfg = SDK.SpeechConfig.fromAuthorizationToken(AZ.token, AZ.region);
  cfg.speechSynthesisOutputFormat = SDK.SpeechSynthesisOutputFormat.Audio24Khz48KBitRateMonoMp3;
  AZ.speechCfg = cfg;
  AZ.synth = new SDK.SpeechSynthesizer(cfg, null); // null: devuelve el audio, no lo reproduce
  try { SDK.Connection.fromSynthesizer(AZ.synth).openConnection(); } catch {}
}
function voiceFor(scene) { return S.voices[scene.id] || scene.voice; }
// «Lento» no estira las vocales: baja solo un poco la velocidad y pone pausas donde una persona respira.
const LENTO = -15;
function conPausas(text, lento) {
  const t = escXml(text);
  return lento ? t.replace(/([,;:])\s+/g, '$1<break time="300ms"/> ').replace(/([.!?])\s+(?=\S)/g, '$1<break time="450ms"/> ') : t;
}
function ssml(text, voice, velocidad = S.rate) {
  const rate = velocidad ? `${velocidad > 0 ? "+" : ""}${velocidad}%` : "0%";
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-US"><voice name="${voice}"><prosody rate="${rate}">${conPausas(text, velocidad <= LENTO)}</prosody></voice></speak>`;
}
function azureSynthSsml(doc, chars) {
  return new Promise((resolve, reject) => {
    if (!AZ.synth) return reject({ code: "tts", detail: "sin sintetizador" });
    AZ.synth.speakSsmlAsync(doc, (res) => {
      if (res.reason === SDK.ResultReason.SynthesizingAudioCompleted) { S.usage.ttsChars += chars; resolve(res.audioData); }
      else {
        let detail = "";
        try { detail = SDK.CancellationDetails.fromResult(res).errorDetails; } catch {}
        reject({ code: "tts", detail });
      }
    }, (err) => reject({ code: "tts", detail: String(err) }));
  });
}

/* ---------------- audio de salida: un solo AudioContext ---------------- */
let ctx = null;
const player = { queue: [], playing: null, gen: 0, onIdle: null };
function unlockAudio() {
  if (!ctx) {
    const c = ctx = new (window.AudioContext || window.webkitAudioContext)();
    // Interrupción sin salir de la app (llamada, Siri): el audio y el micrófono se detienen sin aviso.
    // Se espera medio segundo para ignorar los cambios breves al configurar la sesión de audio.
    c.onstatechange = () => {
      if (c.state === "running") return;
      setTimeout(() => {
        if (c === ctx && c.state !== "running" && !preparing && S.scene && ["listening", "hearing", "thinking", "speaking"].includes(S.state)) pauseSession("Se interrumpió el audio. Toca Continuar.");
      }, 500);
    };
  }
  if (ctx.state !== "running") ctx.resume().catch(() => {});   // iOS usa también «interrupted» tras una llamada
  const b = ctx.createBuffer(1, 1, 22050); const s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination); s.start(0);
  try { if (navigator.audioSession) navigator.audioSession.type = "play-and-record"; } catch {}
}
// La voz de Azure no depende de haber conversado antes: se prepara aquí y, si la conexión quedó vieja, se reintenta una vez.
async function sintetizar(item) {
  for (let intento = 0; ; intento++) {
    try {
      await azureToken();
      if (!AZ.synth) makeSynth();
      return await azureSynthSsml(item.ssml, item.text.length);
    } catch (e) {
      if (intento || e?.code === "sin_horas") throw e;
      logDebug("TTS reintento: " + (e?.detail || e?.code));
      try { AZ.synth?.close(); } catch {}
      AZ.synth = null; AZ.exp = 0;
    }
  }
}
// Encola una frase: arranca la síntesis ya y reproduce en orden.
function speakSentence(text, gen) {
  speakItem({ text, gen, ssml: ssml(text, voiceFor(S.scene)) });
}
function speakItem(item) {
  // Tope de 8 s (15 s la corrección, que es larga y suena después del personaje): una síntesis colgada no debe bloquear la cola
  const tope = item.coach ? 15000 : 8000;
  // 17-nov: un audio ya grabado (item.url, p. ej. la escucha con acentos) se reproduce tal cual; si no carga, se sintetiza con Azure
  const grabado = item.url ? fetch(item.url).then((r) => { if (!r.ok) throw { code: "audio", detail: r.status }; return r.arrayBuffer(); })
    .catch((e) => { logDebug("Audio grabado no cargó → Azure: " + (e?.detail || e?.message || e)); return sintetizar(item); }) : null;
  item.ready = Promise.race([
    (grabado || sintetizar(item)).then((ab) => ctx.decodeAudioData(ab.slice(0))),
    new Promise((_, rej) => setTimeout(() => rej({ code: "tts", detail: `sin respuesta en ${tope / 1000} s` }), tope)),
  ])
    .catch((e) => {
      if (e?.code === "sin_horas") { avisoPase(e.motivo); return { sinPase: true }; }   // sin pase no hay voz: no se finge con la del teléfono
      window.Fallos?.registrar("voz", item.coach ? "coach" : "personaje", e?.code || "desconocido", e?.detail || e?.status);
      // La corrección ya está escrita: mejor sin voz que con la del teléfono (salía robótica y con acento de España)
      if (item.coach) { logDebug("TTS coach falló: " + (e.detail || e.code)); return { sinVoz: true }; }
      logDebug("TTS Azure falló → voz del sistema: " + (e.detail || e.code)); return { fallback: true };
    });
  player.queue.push(item);
  if (!player.playing) playNext();
}
async function playNext() {
  const item = player.queue.shift();
  if (!item) { player.playing = null; if (player.onIdle) player.onIdle(); return; }
  player.playing = item;
  const buf = await item.ready;
  if (item.gen !== S.gen) { player.playing = null; item.onEnd?.(); return playNext(); }   // quien la espera no debe quedarse colgado
  // Probar una voz con la voz del sistema engañaría: se avisa que no cargó
  if (buf && buf.sinPase) { item.onEnd?.(); return playNext(); }
  if (buf && buf.sinVoz) {
    if (!S.avisoVozCoach) { S.avisoVozCoach = true; notice("La voz de la corrección no cargó. Está escrita en el chat.", "info", 8000); }
    item.onEnd?.(); return playNext();
  }
  if (item.preview && buf && buf.fallback) { notice("No pude cargar esa voz. Intenta de nuevo o elige otra."); item.onEnd?.(); return playNext(); }
  if (S.turnMetrics && !S.turnMetrics.firstAudio && !item.coach) { S.turnMetrics.firstAudio = now(); finishMetrics(); }
  if (!item.preview && S.state !== "speaking" && S.state !== "paused") setState("speaking", "");   // oír algo en pausa no reanuda la conversación
  if (item.onStart) item.onStart();
  if (buf && buf.fallback) {
    // Cambiar a la voz del teléfono sin decirlo hace pensar que la app se dañó: se avisa una vez por escena
    if (S.scene && !S.avisoVozSistema && $("#talk") && !$("#talk").hidden) { S.avisoVozSistema = true; notice("La voz del personaje no cargó. Uso la voz del teléfono; el texto está en el chat.", "info", 8000); }
    if (item.parts) {   // corrección: cada parte en su idioma
      for (const [lang, t] of item.parts) {
        if (item.gen !== S.gen) break;
        await systemSpeak(t, item, lang === "es" ? "es-MX" : "en-US");
      }
    } else await systemSpeak(item.coach ? item.plain : item.text, item);
  } else {
    await new Promise((res) => {
      const src = ctx.createBufferSource();
      src.buffer = buf; src.connect(ctx.destination);
      item.src = src; item.finish = res; src.onended = res; src.start(0);
      setTimeout(res, buf.duration * 1000 + 1500);   // con el audio suspendido «ended» no llega y la voz quedaría esperando para siempre
      if (item.preview && ctx.state !== "running") notice("El audio del teléfono está en pausa. Toca Probar otra vez.");
    });
  }
  if (item.onEnd) item.onEnd();
  playNext();
}
function systemSpeak(text, item, lang = "en-US") {
  return new Promise((res) => {
    if (!("speechSynthesis" in window)) return res();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang; u.onend = res; u.onerror = res;
    item.utter = true; item.finish = res;   // iOS a veces no avisa el final: stopSpeaking debe poder liberar la cola
    speechSynthesis.speak(u);
  });
}
/* ---------------- corrección por voz (coach) ----------------
   Voz distinta a la del personaje. Suena cuando el personaje termina su turno,
   nunca encima de él, y resalta la tarjeta que se está leyendo. */
// Una voz nativa por idioma: la voz multilingüe salía ronca en la primera palabra al pasar del inglés al español.
const COACH_VOICES = [{ en: "en-US-AvaNeural", es: "es-MX-DaliaNeural" }, { en: "en-US-AndrewNeural", es: "es-MX-JorgeNeural" }];
function coachVoice() { const v = S.scene ? voiceFor(S.scene) : ""; return /Ava/.test(v) ? COACH_VOICES[1] : COACH_VOICES[0]; }
// «Nativo» solo si dice algo distinto de «Correcto»: si son la misma frase no se muestra ni se lee dos veces
const normFrase = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9']+/g, " ").trim();
const nativoDistinto = (c) => !!c.natural && (c.ok || normFrase(c.natural) !== normFrase(c.better));
function coachParts(c) {
  // [idioma, texto]: el español lo dice en español y las frases en inglés, en inglés y un poco más lento.
  const p = [];
  if (!c.ok && c.better) { p.push(["es", "Mejor di:"], ["en", c.better]); }
  if (nativoDistinto(c)) { p.push(["es", c.ok ? "Está bien. Un nativo diría:" : "Y más natural:"], ["en", c.natural]); }
  if (c.tip) p.push(...trozosTip(c.tip, [c.original, c.better, c.natural]));
  return p;
}
// ¿Lo citado es español? Una palabra suelta sin tilde («parece») se leía con la voz inglesa.
// Inglés si aparece en las frases en inglés de la corrección; si no, español cuando tiene tilde, palabras
// frecuentes del español o terminaciones españolas sin rasgos del inglés.
const ES_FRECUENTES = new Set("de la el los las un una que en es se no por para con como del al lo su sus más pero ya muy hay ser estar tener hacer decir parece parecer suena sueña dice digo hace tiene está están eres soy fue era desde hace cuando donde quien porque sino también entonces ahora aquí allí bien mal mejor peor".split(" "));
function citaEnEspanol(cita, ingles) {
  const t = cita.toLowerCase().trim();
  if (/[áéíóúñ¿¡]/i.test(t)) return true;
  if (ingles.some((f) => f && ` ${normFrase(f)} `.includes(` ${normFrase(t)} `))) return false;
  const pal = t.split(/[^a-zà-ÿ]+/).filter(Boolean);
  if (!pal.length) return false;
  if (pal.some((w) => ES_FRECUENTES.has(w))) return true;
  return pal.every((w) => w.length >= 5 && !/(th|sh|w|k|ee|oo|y$)/.test(w) && /(ción|ciones|mente|dad|ado|ada|ido|ida|ando|iendo|ece|ecen)$/.test(w));
}
// La explicación mezcla español con frases en inglés entre comillas: cada trozo se lee en su idioma.
// «…» siempre es español (así lo pide el prompt); "…" es inglés salvo que lo citado sea claramente español.
// Sin comillas leídas como signos: la ' tras un número se pronunciaba «minutos».
function trozosTip(tip, ingles = []) {
  const t = String(tip), out = [], letra = (c) => !!c && /[A-Za-zÀ-ÿ0-9]/.test(c);
  let es = "", i = 0;
  const cierraEs = () => { const s = es.replace(/^[\s,.;:]+/, "").trim(); if (/[A-Za-zÀ-ÿ]/.test(s)) out.push(["es", s]); es = ""; };
  while (i < t.length) {
    const c = t[i], par = { '"': '"', "“": "”", "«": "»" }[c];
    let fin = -1;
    if (par) fin = t.indexOf(par, i + 1);
    else if ((c === "'" || c === "‘") && !letra(t[i - 1])) {
      for (let j = i + 1; j < t.length; j++) if ((t[j] === "'" || t[j] === "’") && !letra(t[j + 1])) { fin = j; break; }   // friend's no cierra
    }
    if (fin > i + 1) {
      const cita = t.slice(i + 1, fin).trim();
      if (c === "«" || citaEnEspanol(cita, ingles)) es += " " + cita + " ";   // lo citado está en español
      else { cierraEs(); out.push(["en", cita]); }
      i = fin + 1;
    } else { es += c; i++; }
  }
  cierraEs();
  return out;
}
// Un bloque <voice> por trozo: garantiza que cada uno salga en su idioma, también a mitad de frase.
function coachSsml(parts) {
  const v = coachVoice();
  const body = parts.map(([lang, t]) => lang === "es"
    ? `<voice name="${v.es}">${escXml(t)}<break time="120ms"/></voice>`
    : `<voice name="${v.en}"><prosody rate="-12%">${escXml(t)}</prosody><break time="200ms"/></voice>`).join("");
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-US">${body}</speak>`;
}
const AVISO_COACH = "Corrección · toca el círculo para saltarla";
const coachQ = [];
function queueCoach(c, card, gen) {
  // En voz alta solo la frase corregida: la pregunta ya sonó y toca responder. «Escuchar» lee la explicación completa
  if (!S.voiceCorr || c.ok || !c.better) return;
  coachQ.push({ parts: [["es", "Mejor di:"], ["en", c.better]], card, gen });
  maybeCoach();
}
function maybeCoach() {
  if (!coachQ.length || player.playing || player.queue.length) return;
  if (!["listening", "speaking"].includes(S.state)) return;
  while (coachQ.length && coachQ[0].gen !== S.gen) coachQ.shift();   // José ya habló otra vez: las viejas quedan solo en pantalla
  if (!coachQ.length) return;
  const job = coachQ.shift();
  const plain = job.parts.map((p) => p[1]).join(" ");
  S.lastCoachText = plain;
  const gen = S.gen;
  speakItem({
    coach: true, gen, text: plain, plain, parts: job.parts, ssml: coachSsml(job.parts),
    onStart: () => { job.card.classList.add("reading"); if (!$("#reintento") && !S.pruebaAgotada) job.card.scrollIntoView({ block: "nearest", behavior: "smooth" }); $("#live").textContent = ""; $("#stateLabel").textContent = AVISO_COACH; },
    onEnd: () => { job.card.classList.remove("reading"); },
  });
  player.onIdle = () => { if (gen === S.gen && S.state === "speaking") setState("listening", ""); maybeCoach(); };
}
let replayNow = null;   // la corrección que ya está sonando: otro toque en la misma tarjeta no la repite
function replayCoach(c, card) {
  unlockAudio();   // viene de un toque; si Azure no está, speakItem cae a la voz del sistema
  const parts = coachParts(c); if (!parts.length) return;
  const plain = parts.map((p) => p[1]).join(" ");
  if (replayNow && replayNow.card === card && replayNow.gen === S.gen && Date.now() < replayNow.until) return;
  S.lastCoachText = plain;
  const gen = S.gen;
  replayNow = { card, gen, until: Date.now() + 12000 + plain.length * 150 };
  speakItem({ coach: true, gen, text: plain, plain, parts, ssml: coachSsml(parts),
    onStart: () => { card.classList.add("reading"); $("#stateLabel").textContent = AVISO_COACH; }, onEnd: () => { card.classList.remove("reading"); replayNow = null; } });
  player.onIdle = () => { if (gen === S.gen && S.state === "speaking") setState("listening", ""); };
}

// Fuera de una conversación (Repaso): lee la corrección completa, cada parte en su idioma
function leerCorreccion(c) {
  unlockAudio();
  stopSpeaking();
  const parts = coachParts(c);
  if (!parts.length) return Promise.resolve();
  const plain = parts.map((p) => p[1]).join(" ");
  return new Promise((res) => speakItem({ coach: true, gen: S.gen, text: plain, plain, parts, ssml: coachSsml(parts), onEnd: res }));
}

function stopSpeaking() {
  S.gen++;
  document.querySelectorAll(".proof.reading").forEach((el) => el.classList.remove("reading"));
  for (const it of player.queue) it.gen = -1;
  player.queue = [];
  if (player.playing) {
    try { player.playing.src && player.playing.src.stop(0); } catch {}
    player.playing.finish?.();   // con el AudioContext suspendido «ended» no llega: se libera la cola igual
    if (player.playing.utter && "speechSynthesis" in window) speechSynthesis.cancel();
  }
  if (S.chatCtl) { try { S.chatCtl.abort(); } catch {} S.chatCtl = null; }
}

/* ---------------- micrófono + VAD + STT ---------------- */
let micStream = null, vadNode = null;
let micLost = false;            // la pista del micrófono murió: Continuar debe abrirlo de nuevo
let preparing = false;          // abriendo micrófono y voz (el aviso de permisos puede interrumpir el audio)
const ring = [];                // cuadros previos al inicio de voz
let stt = null;                 // sesión de reconocimiento activa
let bargeFrames = 0;

// WAV de 16 kHz, 16 bits, mono, a partir de los cuadros del micrófono
function wavDe(cuadros) {
  const n = cuadros.reduce((a, f) => a + f.length, 0), buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const txt = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  txt(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); txt(8, "WAVE"); txt(12, "fmt "); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 16000, true); v.setUint32(28, 32000, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); txt(36, "data"); v.setUint32(40, n * 2, true);
  let o = 44;
  for (const f of cuadros) for (let i = 0; i < f.length; i++, o += 2) { const s = Math.max(-1, Math.min(1, f[i])); v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
  return new Blob([buf], { type: "audio/wav" });
}
function f32ToI16(f) {
  const out = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) { const s = Math.max(-1, Math.min(1, f[i])); out[i] = s < 0 ? s * 0x8000 : s * 0x7fff; }
  return out.buffer;
}

// Justo después de una llamada el teléfono puede dejar estas esperas sin respuesta: la app no debe quedarse «Preparando…»
const conTope = (p, ms, code) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej({ code }), ms))]);
const TOPE_MIC = 10000, TOPE_PERMISO = 60000, TOPE_VAD = 45000;   // leer el permiso o bajar el detector con datos lentos no es un fallo

/* Micrófono apagado de verdad cuando no se usa: en iPhone el punto naranja no debe quedar encendido en «Hoy» o en el repaso.
   Solo fuera de una escena o con la escena en pausa; Continuar y la próxima escucha lo vuelven a abrir. */
let vadPausaDesde = 0;
function apagarMic() {
  if (micEnCurso && !vadNode) return;   // se está abriendo: quien lo pidió de último lo apaga al terminar, si ya nadie lo usa
  const st = micStream;
  try { vadNode?.pause(); } catch {}
  try { vadNode?.destroy?.(); } catch {}
  vadNode = null; micStream = null;
  if (st) micLost = true;   // quien solo escribe no recibe el aviso de permiso al volver
  st?.getTracks().forEach((t) => t.stop());
}
setInterval(() => {
  if (!micStream || !vadPausaDesde || unaVez || stt || preparing) return;
  if (S.scene && !["paused", "idle"].includes(S.state)) return;
  if (Date.now() - vadPausaDesde > 15000) apagarMic();
}, 5000);
/* La detección de voz (onnxruntime, 127 KB comprimido, + vad) se carga al abrir el micrófono por primera vez,
   o en reposo unos segundos después de abrir la app: el inicio no la espera */
const LIB_ORT = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.14.0/dist/ort.min.js";
const LIB_VAD = "https://cdn.jsdelivr.net/npm/@ricky0123/vad-web@0.0.22/dist/bundle.min.js";
let vadLista = null;
const cargarScript = (src) => new Promise((ok, mal) => {
  const t = document.createElement("script"); t.src = src; t.onload = ok; t.onerror = () => { t.remove(); mal(new Error("lib_voz")); };
  document.head.appendChild(t);
});
function cargarVad() {
  return vadLista ||= (async () => { if (!window.ort) await cargarScript(LIB_ORT); if (!window.vad) await cargarScript(LIB_VAD); })()
    .catch((e) => { vadLista = null; throw e; });
}
// El modelo y el motor (2,5 MB) se bajan antes de tocar el micrófono: con 3 Mbps o menos, pedirlos después del toque lo dejaba sin abrir
const VAD_PESADOS = ["https://cdn.jsdelivr.net/npm/@ricky0123/vad-web@0.0.22/dist/silero_vad_legacy.onnx", "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.14.0/dist/ort-wasm-simd.wasm"];
let vadModelo = null;
function precargarModelo() {
  return vadModelo ||= Promise.all(VAD_PESADOS.map((u) => fetch(u).then((r) => { if (!r.ok) throw r.status; return r.arrayBuffer(); }))).then(() => true).catch(() => { vadModelo = null; });
}
const conDatos = () => !navigator.connection?.saveData;
function precargarVad() {
  const ya = () => cargarVad().catch(() => {});
  setTimeout(() => (window.requestIdleCallback ? requestIdleCallback(ya, { timeout: 4000 }) : ya()), 2500);
}
const AVISO_MIC = {
  permiso: () => (S.prueba ? `Toca «Permitir» para que ${primerNombre()} te escuche. Tu voz no se guarda. O escribe abajo.` : "Toca «Permitir» en el aviso del micrófono para que te escuche. O escribe abajo."),
  voz: () => "Abriendo tu micrófono…",
  lento: () => "Cargando la parte de voz. Tu conexión va lenta; también puedes escribir abajo.",
};
// Cuenta en pantalla qué espera el micrófono, solo mientras esa misma espera siga a la vista
const avisoMic = (gen = S.gen) => (fase) => { if (preparing && gen === S.gen && S.state === "thinking") $("#live").textContent = AVISO_MIC[fase](); };
// Dos toques mientras se abre comparten el mismo micrófono: dos a la vez silencian uno en iPhone
let micEnCurso = null, soltarApertura = null;
const startMic = (aviso) => (micEnCurso ||= abrirMic(aviso).finally(() => { micEnCurso = null; }));
// Fin de turno: en la prueba y hasta B2 se espera más, porque buscar una palabra en otro idioma hace pausas largas
function cuadrosFin() {
  const base = CFG.END_OF_TURN_FRAMES || 8, nivel = S.scene?.nivel || S.level;
  return !S.scene ? base : S.prueba ? base + 8 : /^A/.test(nivel) ? base + 6 : /^B/.test(nivel) ? base + 3 : base;
}
// Fuera de la conversación (repaso, carpeta) también se corta el que aún se está abriendo: si no, quedaría vivo junto al otro
function soltarMic() {
  if (micEnCurso && !vadNode) { soltarApertura?.(); micStream?.getTracks().forEach((t) => t.stop()); }
  apagarMic();
}
async function abrirMic(aviso) {
  const suelto = new Promise((_, rej) => { soltarApertura = () => rej({ code: "mic_tope" }); });
  suelto.catch(() => {});
  const lib = cargarVad(); lib.catch(() => {});
  precargarModelo();   // baja mientras la persona responde el permiso
  const pedido = navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  pedido.catch(() => {});
  const permiso = await conTope(Promise.resolve(navigator.permissions?.query({ name: "microphone" })), 800).then((p) => p?.state, () => null);
  if (permiso !== "granted") aviso?.("permiso");
  // En el navegador de Instagram el permiso puede quedarse colgado sin mostrar nada: ahí no se espera un minuto
  const tope = permiso === "granted" || EN_APP ? TOPE_MIC : TOPE_PERMISO;
  // Si el permiso llega tarde, ese micrófono ya nadie lo usa: se apaga
  micStream = await Promise.race([suelto, conTope(pedido, tope, "mic_tope")]).catch((e) => { pedido.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => {}); throw e; });
  aviso?.("voz");
  const lento = setTimeout(() => aviso?.("lento"), 6000);
  const stream = micStream;
  try {
    await Promise.race([suelto, conTope(lib, TOPE_VAD, "vad_tope")]);
    const source = ctx.createMediaStreamSource(stream);
    vadNode = await Promise.race([suelto, conTope(vad.AudioNodeVAD.new(ctx, {
      model: "legacy",
      positiveSpeechThreshold: 0.6,
      negativeSpeechThreshold: 0.45,
      redemptionFrames: cuadrosFin(),
      preSpeechPadFrames: 2,
      minSpeechFrames: 3,
      onFrameProcessed: onFrame,
      onSpeechStart,
      onSpeechEnd,
      onVADMisfire,
    }), TOPE_VAD, "vad_tope")]);
    vadNode.receive(source);
    // Se anota desde cuándo está en pausa la detección de voz: si nadie la usa, el micrófono se apaga (ver apagarSiOcioso)
    const vp = vadNode.pause.bind(vadNode), vs = vadNode.start.bind(vadNode);
    vadNode.pause = () => { vadPausaDesde = Date.now(); return vp(); };
    vadNode.start = () => { vadPausaDesde = 0; return vs(); };
    vadNode.start();
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    micStream = null; vadNode = null;
    throw e;
  } finally { clearTimeout(lento); }
  micLost = false;
  stream.getAudioTracks()[0].addEventListener("ended", () => {
    if (stream !== micStream) return;
    try { vadNode?.pause(); } catch {}
    try { vadNode?.destroy?.(); } catch {}
    vadNode = null; micStream = null; micLost = true;   // Continuar o la próxima escena lo abren de nuevo
    if (S.scene && S.state !== "idle") pauseSession("El micrófono se cortó. Toca Continuar.");
  });
  // Una llamada silencia el micrófono sin apagarlo: la app diría «Escuchando» sin oír nada
  const pista = stream.getAudioTracks()[0];
  pista.addEventListener("mute", () => setTimeout(() => {
    if (stream === micStream && pista.muted && !preparing && S.scene && ["listening", "hearing", "thinking", "speaking"].includes(S.state)) pauseSession("Se interrumpió el micrófono. Toca Continuar.");
  }, 800));
}
// ¿El audio quedó inservible? iOS puede dejarlo así tras una llamada, y reactivarlo no siempre basta.
function audioDanado() {
  if (!ctx || ctx.state !== "running") return true;
  const pista = micStream?.getAudioTracks()[0];
  return !pista || pista.muted || pista.readyState !== "live";
}
// Suelta todo lo de audio. Debe correr dentro del toque en Continuar, para que iOS permita crearlo de nuevo.
function reiniciarAudio() {
  try { vadNode?.pause(); } catch {}
  try { vadNode?.destroy?.(); } catch {}
  vadNode = null;
  micStream?.getTracks().forEach((t) => t.stop());
  micStream = null;
  const viejo = ctx; ctx = null;
  if (viejo) { viejo.onstatechange = null; viejo.close().catch(() => {}); }
}

function onFrame(probs, frame) {
  if (!frame) return;
  ring.push(frame); if (ring.length > 4) ring.shift();
  if (stt && !stt.closed) { stt.push.write(f32ToI16(frame)); stt.frames++; if (unaVez) unaVez.audio?.push(frame); }
  // Interrupción: solo si la voz es sostenida (evita que el eco del parlante corte al personaje)
  if (S.state === "speaking" && stt && S.bargeIn && !player.playing?.coach) {
    bargeFrames = probs.isSpeech > 0.85 ? bargeFrames + 1 : Math.max(0, bargeFrames - 1);
    if (bargeFrames >= 3) { bargeFrames = 0; logDebug("Interrupción"); stopSpeaking(); setState("hearing", ""); }
  }
}

// El turno en curso. En modo manual cada tramo de voz se suma a «partes» y nada se envía hasta tocar Listo.
// cierre: tramo que ya se calló y espera el texto de Azure. id: cambia al salir o empezar; lo que llegue de un turno viejo se ignora.
const turno = { partes: [], cerrando: false, segmento: null, cierre: null, id: 0 };
function modoManual() { return !!S.scene && store.get(S.scene.prep ? "manualSim" : "manualConv", !!S.scene.prep); }

// Seguridad de lo reconocido en este turno: [confianza de Azure, palabras]
const confTurno = [];
function confianzaDe(result) {
  try {
    const j = JSON.parse(result.properties?.getProperty?.(SDK.PropertyId.SpeechServiceResponse_JsonResult) || result.json);
    const v = j.NBest?.[0]?.Confidence;
    return typeof v === "number" ? v : null;
  } catch { return null; }
}
function promedioConf() {
  const palabras = confTurno.reduce((n, x) => n + x[1], 0);
  return palabras ? confTurno.reduce((n, x) => n + x[0] * x[1], 0) / palabras : null;
}
const CONF_MINIMA = 0.5;   // estimado: se ajusta con las confianzas que guarda cada sesión
// Devuelve por qué no conviene corregir lo oído, o null si se puede corregir.
function oidoDudoso(text, conf) {
  const ws = String(text).match(/[A-Za-z0-9']+/g) || [];
  if (ws.length < 2) return "corta";     // de una sola palabra no se puede saber qué querías decir
  if (ws.some((w) => /[bcdfghjklmnpqrstvwxz]{6,}/i.test(w))) return "ruido";   // 6 consonantes seguidas: ninguna palabra común («strengths» tiene 5)
  if (conf != null && conf < CONF_MINIMA) return "dudosa";
  return null;
}

// Una sola frase fuera de la conversación (Repaso). Usa el mismo micrófono y reconocimiento de la conversación.
let unaVez = null;
// pron: además evalúa la pronunciación por sonido (sin frase de referencia: se evalúa lo que la persona dijo)
// grabar: guarda en memoria los mismos cuadros que van a Azure (16 kHz) para que la persona se oiga; nunca se sube
// minPalabras: con frases largas (respuestas de entrevista) una pausa para recordar no cierra el intento;
// se sigue escuchando y se juntan los tramos hasta tener ese número de palabras, tocar Listo o llegar al tope de tiempo.
async function escucharUnaVez(parcial, { pron = false, grabar = false, minPalabras = 0 } = {}) {
  if (!vadNode) await startMic(); else vadNode.start();
  let terminar;
  const promesa = new Promise((r) => { terminar = r; });
  const junta = (t) => [u.acum, t].filter((x) => x && x.trim()).join(" ").trim();
  const u = unaVez = { acum: "", minPalabras, parcial: (t) => parcial(junta(t)), pron: pron ? [] : null, audio: grabar ? [] : null, cerrando: null,
    fin: (t) => { if (unaVez !== u) return; unaVez = null; try { vadNode?.pause(); } catch {} terminar(t); } };
  u.junta = junta;
  return {
    promesa,
    palabras: () => u.pron || [],
    grabacion: () => (u.audio?.length ? wavDe(u.audio) : null),
    parar: async () => { const s = stt; const t = s ? await closeStt() : u.cerrando ? await u.cerrando : ""; if (s && u.pron) u.pron.push(...s.pron); u.fin(junta(t)); },
    cancelar: () => { if (unaVez === u && stt) { stt.discard = true; closeStt(); } u.fin(""); },
  };
}

function onSpeechStart() {
  if (unaVez) { if (!stt) { openStt(!!unaVez.pron); for (const f of ring) { stt.push.write(f32ToI16(f)); stt.frames++; unaVez.audio?.push(f); } } return; }
  if (S.state === "paused" || S.state === "idle" || turno.cerrando) return;
  if (S.state === "thinking" && modoManual()) return;   // ya cerraste tu turno: lo que suene ahora no es parte de él
  if (player.playing?.coach) return;     // repetir en voz baja o un ruido no corta la corrección; se salta tocando el círculo
  bargeFrames = 0;                      // sin interrupción también se abre: si sigues hablando al terminar el personaje, cuenta
  openStt(PRON_CONV, true);
  for (const f of ring) { stt.push.write(f32ToI16(f)); stt.frames++; }
  if (S.state !== "speaking") setState("hearing", "");
}

// Un ruido o una frase que no se entendió no te devuelve el turno si la respuesta del personaje sigue en camino
function volverAlTurno(caption) {
  const espera = !!S.chatCtl || [player.playing, ...player.queue].some((x) => x && x.gen === S.gen && !x.coach && !x.preview);
  setState(espera ? "thinking" : "listening", espera ? "" : caption);
}
function onVADMisfire() {
  if (stt) { stt.discard = true; closeStt(); }
  if (S.state === "hearing") volverAlTurno("");
}

// ¿Lo reconocido es un trozo, en el mismo orden, de lo que acaba de sonar por el parlante?
function isEcho(text, ref) {
  if (!ref) return false;
  const A = text.toLowerCase().match(/[a-z']+/g) || [], B = ref.toLowerCase().match(/[a-z']+/g) || [];
  if (!A.length) return false;
  const T = new Array(B.length + 1).fill(0);
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1, prev = 0; j >= 0; j--) { const cur = T[j]; T[j] = A[i] === B[j] ? prev + 1 : Math.max(T[j], T[j + 1]); prev = cur; }
  return T[0] / A.length > 0.75;
}

async function onSpeechEnd() {
  if (!stt) return;
  if (unaVez) {
    const u = unaVez, s = stt;
    u.cerrando = closeStt();
    const t = await u.cerrando;
    if (u.pron) u.pron.push(...s.pron);
    if (t) {                             // sin texto sigue escuchando hasta Listo o el tope de tiempo
      const todo = u.junta(t);
      if (todo.split(/\s+/).length >= (u.minPalabras || 0)) u.fin(todo);
      else { u.acum = todo; u.cerrando = null; u.parcial(""); }   // frase larga: la pausa no cierra el intento
    }
    return;
  }
  const tEnd = now();
  const sess = stt, scene = S.scene, id = turno.id;
  turno.segmento = closeStt();           // si tocas Listo ahora, espera a este tramo
  const text = await turno.segmento;
  if (sess.discard || S.scene !== scene || turno.id !== id) return;   // saliste mientras se cerraba el reconocimiento
  const enPausa = S.state === "paused";
  if (!text) { if (S.state === "hearing") volverAlTurno(turno.partes.length ? undefined : "No te entendí. Repite, por favor."); return; }
  if (sess.overTTS && !S.bargeIn && (S.state === "speaking" || enPausa)) return;   // hablaste encima con la interrupción apagada
  // Eco: solo si la voz empezó con el parlante sonando. Una respuesta normal puede repetir palabras de la pregunta.
  if (sess.overTTS) {
    const lastBot = [...S.history].reverse().find((t) => t.role === "assistant");
    if (isEcho(text, lastBot?.content) || isEcho(text, S.lastCoachText)) {
      logDebug("Descartado por eco: " + text); S.pronTurno = [];
      if (S.state === "hearing") volverAlTurno("");
      return;
    }
  }
  if (enPausa) { if (!S.retry) turno.partes.push(text); return; }   // pausaste justo al callarte: lo dicho te espera en Continuar
  if (S.retry && !turno.partes.length && handleRetry(text)) return;   // repetir una frase no necesita Listo
  if (modoManual() || turno.cerrando) {   // cerrando: tocaste Listo, y cerrarTurno() lo envía junto con lo anterior
    if (S.state === "speaking") return;  // el personaje seguía hablando: tu respuesta aún no ha empezado
    turno.partes.push(text);
    if (S.state === "hearing") setState("listening");
    return;
  }
  userSaid([...turno.partes, text].join(" "), { speechEnd: tEnd, sttDone: now() });   // partes: lo rescatado al pausar a mitad de frase
}

// Botón Listo: cierra el turno ya, sin esperar el silencio
async function cerrarTurno() {
  if (turno.cerrando || !S.scene || S.state === "paused") return;
  if (!modoManual() && !stt && !turno.partes.length) return;    // el cierre automático ya va en camino
  const scene = S.scene, tEnd = now(), id = turno.id;
  turno.cerrando = true;
  setState("thinking", "");
  let resto = "";
  if (stt) { const sess = stt; resto = await closeStt(); if (sess.discard) resto = ""; }
  await turno.segmento;
  if (turno.id !== id) return;                                // saliste mientras se cerraba
  turno.cerrando = false;
  if (S.scene !== scene) return;
  const text = [...turno.partes, resto].filter(Boolean).join(" ").trim();
  turno.partes = text && S.state !== "thinking" ? [text] : [];
  if (S.state !== "thinking") { if (S.state === "listening") setState("listening"); return; }   // pausaste: lo dicho te espera, sin enviarse
  if (!text) { volverAlTurno("No te entendí. Repite, por favor."); return; }
  if (S.retry && handleRetry(text)) { setState("listening", ""); return; }
  userSaid(text, { speechEnd: tEnd, sttDone: now() });
}

// La conversación también puntúa cada sonido (mismo audio, mismo costo). Apagar aquí si sube la latencia.
const PRON_CONV = true;
function openStt(conPron = false, conv = false) {
  if (stt) { stt.discard = true; closeStt(); }
  const fmt = SDK.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1);
  const push = SDK.AudioInputStream.createPushStream(fmt);
  const cfg = SDK.SpeechConfig.fromAuthorizationToken(AZ.token, AZ.region);
  cfg.speechRecognitionLanguage = "en-US";
  cfg.outputFormat = SDK.OutputFormat.Detailed;   // trae la confianza de cada frase
  if (!turno.partes.length) confTurno.length = 0;
  const rec = new SDK.SpeechRecognizer(cfg, SDK.AudioConfig.fromStreamInput(push));
  if (conPron) {   // repaso: puntaje de cada sonido de lo que dijo (mismo audio, mismo costo)
    try {
      const pac = new SDK.PronunciationAssessmentConfig("", SDK.PronunciationAssessmentGradingSystem.HundredMark, SDK.PronunciationAssessmentGranularity.Phoneme, false);
      pac.phonemeAlphabet = "IPA"; pac.nbestPhonemeCount = 1;
      pac.applyTo(rec);
    } catch (e) { logDebug("pronunciación " + e); }
  }
  const sess = { rec, push, conv, pron: [], parts: [], partial: "", frames: 0, closed: false, discard: false, error: null, done: null, overTTS: S.state === "speaking" };
  sess.done = new Promise((resolve) => { sess.resolve = resolve; });
  rec.recognizing = (_s, e) => { sess.partial = e.result.text; if (!sess.discard) unaVez?.parcial?.([...sess.parts, sess.partial].join(" ")); if (!sess.discard && (S.bargeIn || S.state !== "speaking")) $("#live").textContent = [...turno.partes, ...sess.parts, sess.partial].join(" "); };
  rec.recognized = (_s, e) => {
    if (e.result.reason === SDK.ResultReason.RecognizedSpeech && e.result.text) {
      sess.parts.push(e.result.text);
      if (conPron) { try { sess.pron.push(...(window.Estudio?._parseSeg?.(e.result)?.words || [])); } catch {} }
      const c = confianzaDe(e.result);
      if (c != null && !sess.discard) confTurno.push([c, e.result.text.split(/\s+/).length]);
    }
    sess.partial = "";
  };
  rec.canceled = (_s, e) => {
    if (e.reason === SDK.CancellationReason.Error) { sess.error = e.errorDetails || String(e.errorCode); logDebug("STT error: " + sess.error); }
    sess.resolve();
  };
  rec.sessionStopped = () => sess.resolve();
  rec.startContinuousRecognitionAsync(() => {}, (err) => { sess.error = String(err); sess.resolve(); });
  stt = sess;
}

async function closeStt() {
  const sess = stt; if (!sess) return "";
  stt = null;
  if (!sess.closed) { sess.closed = true; try { sess.push.close(); } catch {} }
  if (sess.conv && !sess.discard) turno.cierre = sess;
  const juntar = () => { if (sess.conv && !sess.discard && sess.pron.length) (S.pronTurno ||= []).push(...sess.pron); };
  S.usage.sttSeconds += (sess.frames * 1536) / 16000;
  await Promise.race([sess.done, new Promise((r) => setTimeout(r, 3000))]);
  try { sess.rec.stopContinuousRecognitionAsync(() => sess.rec.close(), () => sess.rec.close()); } catch {}
  juntar();
  if (turno.cierre === sess) turno.cierre = null;
  const i = sess.rescatado && !sess.discard ? turno.partes.lastIndexOf(sess.rescatado) : -1;
  if (i >= 0) turno.partes.splice(i, 1);   // llegó el texto completo: reemplaza lo que rescatarVoz() alcanzó a guardar
  if (sess.error && !sess.discard) {
    if (/quota|429|throttl/i.test(sess.error)) notice("La voz no está disponible por ahora. Puedes seguir escribiendo abajo.");
    else if (/401|auth/i.test(sess.error)) { azureToken(true).catch(() => {}); }
  }
  return [...sess.parts, sess.partial].join(" ").replace(/\s+/g, " ").trim();
}

function similarity(a, b) {
  const wa = new Set(a.toLowerCase().match(/[a-z']+/g) || []);
  const wb = new Set(b.toLowerCase().match(/[a-z']+/g) || []);
  if (!wa.size) return 0;
  let hit = 0; for (const w of wa) if (wb.has(w)) hit++;
  return hit / wa.size;
}

/* ---------------- un turno ---------------- */
async function userSaid(text, m = {}) {
  if (S.sinPase) { avisoPase(S.sinPase); return; }   // sin pase no se envía nada: se queda «Pensando» para siempre
  if (S.prueba && S.r1Contado !== S.pruebaToken) { S.r1Contado = S.pruebaToken; trackPrueba("respuesta1"); }   // primera respuesta de esta prueba
  stopSpeaking();                         // invalida cualquier respuesta previa
  turno.partes = [];                      // si escribes, lo escrito reemplaza lo dicho a medias
  notice("");
  $("#pruebaSalida")?.remove();
  // La frase anterior se quedó sin respuesta: la nueva la reemplaza y no gasta otro turno
  const rehace = S.turnoFallido && S.history.at(-1)?.role === "user";
  if (rehace) { S.history.pop(); quitarParcial(); [...document.querySelectorAll("#log .msg.me")].at(-1)?.remove(); }
  quitarFallo();
  S.lastCoachText = "";
  const gen = S.gen;
  S.turnMetrics = { speechEnd: m.speechEnd || now(), sttDone: m.sttDone || now(), firstToken: 0, firstAudio: 0 };
  const prev = [...S.history].reverse().find((t) => t.role === "assistant")?.content || "";
  S.history.push({ role: "user", content: text });
  if (S.sesion) {
    if (!rehace) S.sesion.turnos++;
    S.sesion.palabras_jose += countWords(text);
    if (S.sesion.turnos % 5 === 0) saveSessionNow();
    if (S.prueba || S.scene?.turnosMax) pruebaTurno(S.sesion.turnos);   // prueba sin cuenta y medición: número fijo de respuestas
  }
  const bubble = addBubble("user", text);
  const pw = m.speechEnd ? (S.pronTurno || []).splice(0) : [];   // escrito a mano no tiene audio
  S.pronTurno = [];
  if (pw.length) {
    (S.pronSesion ||= []).push(...pw);
    const linea = !S.scene?.prep && window.Estudio?._sonidoLinea?.(pw);   // en el simulacro todo queda para el final
    if (linea) bubble.insertAdjacentHTML("beforeend", linea);
  }
  setState("thinking", "");
  const conf = m.speechEnd ? promedioConf() : null;   // escrito a mano no tiene confianza
  confTurno.length = 0;
  if (conf != null) (S.confs ||= []).push(Math.round(conf * 100) / 100);
  S.corrPend = (S.corrPend || 0) + 1;
  correct(text, prev, bubble, conf).finally(() => { S.corrPend--; });      // en paralelo, no bloquea la voz
  await characterTurn(gen);
}

// Si el personaje no contesta, la frase queda guardada y se reintenta con un toque, sin decirla otra vez
const quitarFallo = () => { S.turnoFallido = false; $("#reintento")?.remove(); };
// Lo que el personaje alcanzó a decir en un turno cortado: se quita antes de pedir la respuesta completa
function quitarParcial() {
  for (let el = $("#log").lastElementChild; el && !el.matches(".msg.me"); ) { const antes = el.previousElementSibling; if (el.dataset.parcial) el.remove(); el = antes; }
}
function mostrarFallo(msg) {
  S.turnoFallido = true;
  $("#reintento")?.remove();
  $("#log").insertAdjacentHTML("beforeend", `<div class="reintento" id="reintento" role="status"><b>${esc(msg)}</b><span>Tu frase quedó guardada.</span><button class="primary wide" type="button">Reintentar</button></div>`);
  $("#reintento button").onclick = () => { quitarFallo(); unlockAudio(); notice(""); if (S.state === "paused") resumeSession(); else seguirTurno(); };
  scrollLog();
}
// Si la última frase fue tuya y nadie contestó, responde el personaje; si no, es tu turno
function seguirTurno() {
  if (S.history.at(-1)?.role !== "user" || S.turnoFallido || turno.partes.length || S.pruebaCerrando) { setState("listening", ""); return; }
  stopSpeaking(); quitarParcial();
  setState("thinking", "");
  characterTurn(S.gen);
}

async function characterTurn(gen) {
  const ctl = new AbortController(); S.chatCtl = ctl;
  quitarFallo();
  // «Pensando» tiene tope: 20 s para la primera palabra y 15 s entre una y otra
  let colgado = false, tope = 0;
  const vigilar = (ms) => { clearTimeout(tope); tope = setTimeout(() => { colgado = true; ctl.abort(); }, ms); };
  vigilar(20000);
  const lento = setTimeout(() => { if (gen === S.gen && S.state === "thinking") $("#stateLabel").textContent = "Sigue pensando, la conexión va lenta…"; }, 6000);
  let full = "", pending = "", sentences = 0, bubble = null, fin = false;
  const flush = (force) => {
    // Primera frase sola (arranca rápido); el resto se agrupa para ahorrar peticiones a Azure.
    if (sentences === 0) {
      const m = pending.match(/^(.+?[.!?…])(\s+)/s);
      if (m && m[1].trim().length > 1) { speakSentence(m[1].trim(), gen); sentences++; pending = pending.slice(m[0].length); }
    }
    if (force && pending.trim()) { speakSentence(pending.trim(), gen); sentences++; pending = ""; }
  };
  try {
    const r = await fnFetch("chat", { persona: S.scene.persona, history: S.history, level: S.scene.nivel || S.level, tipo: tipoChat(S.scene), leccion_id: S.scene.returnTo?.kind === "lesson" ? S.scene.returnTo.id : undefined }, ctl.signal);   // una lección puede elegir su propio nivel
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw { code: j.error || "chat", status: j.status || r.status, motivo: j.motivo }; }
    const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (gen !== S.gen) return;
      vigilar(15000); clearTimeout(lento);
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const line = buf.slice(0, i).replace(/^data:\s?/, ""); buf = buf.slice(i + 2);
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        if (ev.d) {
          if (S.turnMetrics && !S.turnMetrics.firstToken) S.turnMetrics.firstToken = now();   // puede ser null si ya sonó la primera frase
          full += ev.d; pending += ev.d;
          if (!bubble) { bubble = addBubble("assistant", ""); bubble.dataset.parcial = "1"; }
          bubble.querySelector(".bubble").textContent = full;
          flush(false);
        } else if (ev.done) {
          fin = true;
          const u = ev.usage || {};
          S.usage.haikuIn += (u.input_tokens || 0); S.usage.haikuOut += (u.output_tokens || 0);
          S.usage.haikuCacheRead += (u.cache_read_input_tokens || 0); S.usage.turns++;
        } else if (ev.error) throw { code: ev.error };
      }
    }
    if (gen !== S.gen) return;
    if (!fin || !full.trim()) throw { code: "corte" };   // el servidor siempre cierra con «done»: sin él, la respuesta llegó cortada
    flush(true);
    full = full.trim();
    if (full) S.history.push({ role: "assistant", content: full });
    if (full && bubble) { delete bubble.dataset.parcial; addAyudas(bubble, full); }
    if (S.sesion && full) S.sesion.palabras_pers += countWords(full);
    scrollLog();
    player.onIdle = () => { if (gen === S.gen && S.state === "speaking") setState("listening", ""); maybeCoach(); };
    if (!player.playing && !player.queue.length) { setState("listening", ""); maybeCoach(); }
  } catch (e) {
    if (gen !== S.gen || (e?.name === "AbortError" && !colgado)) return;
    if (e.code === "sin_horas") { avisoPase(e.motivo); return; }
    // Seguiste hablando después de la última respuesta: no es un fallo, se pasa a la evaluación
    if (S.pruebaFin && ["prueba_agotada", "conversacion_completa"].includes(e.code)) { setState("listening", ""); return; }
    if (sentences) stopSpeaking();   // la respuesta quedó a medias: no sigue sonando sobre el aviso
    const msg = {
      prueba_agotada: PRUEBA_AGOTADA,
      unauthorized: "Tu sesión venció. Vuelve a entrar.",
      cuota_diaria: "Llegaste al máximo de hoy para esta práctica. Mañana puedes seguir.",
      conversacion_completa: "Esta conversación ya terminó. Sal con el botón de arriba a la izquierda para ver tu resumen.",
      leccion: "No encontré el personaje de esta lección. Vuelve a abrir la lección e inténtalo de nuevo.",
      no_session: "Tu sesión venció. Vuelve a entrar.",
    }[e.code];
    if (msg) notice(msg);
    else mostrarFallo(e.code === "rate_limited" ? "Vas muy rápido: espera unos segundos."
      : e.code === "anthropic" ? `${primerNombre()} no alcanzó a responder.${S.pase ? " Esa respuesta no se descontó de tu pase." : ""}`
      : `${primerNombre()} no alcanzó a responder. Revisa tu conexión.`);
    if (e.code === "prueba_agotada") pruebaAgotadaEnLog();
    logDebug("chat error " + JSON.stringify(e));
    if (!["rate_limited", "sin_horas", "prueba_agotada", "cuota_diaria", "conversacion_completa"].includes(e.code)) window.Fallos?.registrar("funcion", "chat", colgado ? "tope" : e.code || e.name || "desconocido", e.message || e.status);
    setState("listening", "");
  } finally { clearTimeout(tope); clearTimeout(lento); if (S.chatCtl === ctl) S.chatCtl = null; }
}

async function correct(text, prev, bubble, conf) {
  const gen = S.gen;
  const corrections = S.corrections;   // la lista de esta sesión, aunque llegue después de salir
  const failed = () => { if (corrections) corrections.failed = (corrections.failed || 0) + 1; S.recapRender?.(); };
  const simulacro = !!S.scene?.prep;   // en una entrevista real nadie te corrige: todo queda para el informe
  // Corregir lo que la app no oyó bien sería corregirte algo que no dijiste: ni corrección ni tarjeta.
  const dudoso = oidoDudoso(text, conf);
  if (dudoso) {
    if (dudoso !== "corta" && !simulacro) { bubble.insertAdjacentHTML("beforeend", `<div class="proof"><span class="muted small">No te entendí con claridad, así que no corrijo esta frase.</span></div>`); scrollLog(); }
    return;
  }
  try {
    const escena = S.scene.title;      // la de este turno, aunque ya hayas cambiado de escena
    const leccion_id = S.scene.returnTo?.kind === "lesson" ? S.scene.returnTo.id : null;
    const r = await fnFetch("corregir", { scene: escena, prev, text });
    if (!r.ok) { failed(); return; }
    const c = await r.json();
    c.original = text;
    if (!c.ok && !c.better) c.ok = true;
    S.usage.sonnetIn += c.usage?.input_tokens || 0; S.usage.sonnetOut += c.usage?.output_tokens || 0;
    if (/^(A1|A2|B1|B2|C1|C2)$/.test(c.cefr)) S.cefrVotes.push(c.cefr);
    // Solo un error de verdad entra solo al repaso; una frase que estaba bien y tiene forma más natural se guarda con un toque
    const tarjeta = { escena, dijiste: text, correcta: c.ok ? "" : c.better, nativo: c.natural, tip: c.tip, contexto: prev, leccion_id };
    if (window.Datos && !c.ok) Datos.addFromCorrection(tarjeta);
    if (!c.ok && c.better && corrections) corrections.push({ original: text, better: c.better, tip: c.tip || "" });
    if (simulacro) { S.recapRender?.(); return; }
    if (!c.ok && c.better) bubble.querySelector(".bubble").innerHTML = wordDiff(text, c.better).said;
    bubble.insertAdjacentHTML("beforeend", proofHTML(c));
    const card = bubble.lastElementChild;
    const acts = document.createElement("div"); acts.className = "proof-acts";   // dos botones van en una fila; con tres (frase bien y forma más natural) bajan de línea
    if (coachParts(c).length) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "replay"; b.innerHTML = `${IC.play}Escuchar`; b.setAttribute("aria-label", "Escuchar la corrección");
      b.onclick = () => replayCoach(c, card);
      acts.appendChild(b);
    }
    const target = c.ok ? c.natural : c.better;
    if (target) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "replay"; b.innerHTML = `${IC.mic}Repetirla yo`; b.setAttribute("aria-label", "Repetir yo la frase corregida");
      b.dataset.retry = "1"; b.onclick = () => askRetry(target, card);
      acts.appendChild(b);
    }
    if (c.ok && c.natural && window.Datos) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "replay"; b.textContent = "+ Guardar en mi repaso";
      b.onclick = () => { Datos.addFromCorrection(tarjeta); b.disabled = true; b.textContent = "✓ En tu cuaderno"; };
      acts.appendChild(b);
    }
    if (acts.children.length) card.appendChild(acts);
    scrollLog();
    queueCoach(c, card, gen);
    S.recapRender?.();
  } catch { failed(); }
}

/* ---------------- «Repetirla yo»: practicar la frase corregida sin que cuente como turno ---------------- */
function retryBox(card, html) {
  let box = card.querySelector(".retry");
  if (!box) { box = document.createElement("div"); box.className = "retry"; box.setAttribute("role", "status"); card.appendChild(box); }
  box.innerHTML = html;
  requestAnimationFrame(() => box.scrollIntoView({ block: "nearest", behavior: "smooth" }));   // la tarjeta puede no ser la última del chat
}
function askRetry(target, card) {
  if (S.sinPase) { avisoPase(S.sinPase); return; }   // sin pase no se reabre el micrófono por la puerta de «Repetirla yo»
  unlockAudio();
  if (player.playing?.coach) { stopSpeaking(); setState("listening", ""); }   // si aún sonaba la corrección, tu turno de repetir va primero
  if (S.state === "paused") resumeSession();
  S.retry = { target, card };
  const cuando = !vadNode ? "Escríbelo abajo o toca el círculo para hablar." : S.state === "speaking" || S.state === "thinking" ? "Dilo en voz alta cuando termine el personaje." : "Dilo en voz alta ahora. Te escucho.";
  retryBox(card, `<b>Ahora dilo tú:</b> ${esc(target)}<span class="muted small">${cuando}</span>`);
}
// Devuelve false si lo dicho no era un intento de repetir: entonces sigue la conversación normal.
function handleRetry(text) {
  const { target, card } = S.retry;
  const score = repeatScore(text, target);
  S.retry = null;
  if (score < 0.4) { card.querySelector(".retry")?.remove(); return false; }
  if (S.sesion) S.sesion.palabras_jose += countWords(text);
  if (S.state === "hearing") volverAlTurno("");
  if (score >= 0.85) retryBox(card, `<span class="ok">✓ Te salió bien. Sigue con la conversación.</span>`);
  else {
    const d = wordDiff(text, target);
    retryBox(card, `<b>Casi.</b><span class="said">${d.said}</span><span class="fixed">${d.fixed}</span><button type="button" class="replay" data-again>${IC.mic}Intentar de nuevo</button>`);
    card.querySelector("[data-again]").onclick = () => askRetry(target, card);
  }
  return true;
}

/* ---------------- balance al terminar ---------------- */
const CRITERIOS = [["objetivo", "Lograste el objetivo"], ["desarrollo", "Desarrollaste tus respuestas"], ["precision", "Inglés correcto"], ["naturalidad", "Sonó natural"]];
const TOPE_EVAL = 90000;   // muy por encima de una evaluación lenta (estimado); pasado esto se ofrece intentar de nuevo
const MIN_EVAL = 3;   // con menos respuestas no hay material para evaluar y no se gasta la llamada
const faltanTxt = (n) => (n === 1 ? "te falta 1" : `te faltan ${n}`);
function evalHTML(ev) {
  if (ev.corta) return `<p class="muted small">Con ${MIN_EVAL} respuestas o más recibes una evaluación de la práctica completa.</p>`;
  if (ev.loading) return `<div class="eval" role="status"><span class="lbl">Evaluación de la práctica</span><span class="muted">Leyendo toda la conversación…</span></div>`;
  if (ev.failed) return `<div class="eval" role="status"><span>No pude evaluar esta práctica.</span><button class="ghost" id="rcEval">Intentar de nuevo</button></div>`;
  const v = ev.v, d = ev.prev ? v.puntaje - ev.prev.puntaje : null;
  // Una diferencia de 5 puntos es una sola nota de un criterio: no se presenta como avance ni retroceso.
  const delta = d === null ? "" : Math.abs(d) <= 5 ? `Parecido a tu intento anterior (${ev.prev.puntaje})` : `${d > 0 ? "+" : "−"}${Math.abs(d)} frente a tu intento anterior (${ev.prev.puntaje})`;
  const logro = { si: `<span class="ok">✓ Cumpliste el reto anterior</span>`, parcial: `<span class="muted small">Cumpliste en parte el reto anterior</span>`, no: `<span class="muted small">El reto anterior sigue pendiente</span>` }[v.reto_logrado] || "";
  const filas = CRITERIOS.map(([k, t]) => { const n = v.criterios[k].nota; return `<div class="evc"><span>${t}</span><span class="dots" role="img" aria-label="${n} de 5">${[1, 2, 3, 4, 5].map((i) => `<i class="${i <= n ? "on" : ""}"></i>`).join("")}</span></div>`; }).join("");
  const porque = CRITERIOS.map(([k, t]) => `<p class="small"><b>${t}.</b> <span class="muted">${esc(v.criterios[k].por_que_es)}</span></p>`).join("");
  return `<div class="eval">
    <span class="lbl">Evaluación de la práctica</span>
    <div class="evtop"><div class="evring" style="--p:${v.puntaje}"><span class="evnum">${v.puntaje}</span></div><span class="muted">de 100</span></div>
    ${delta ? `<span class="evdelta">${delta}</span>` : ""}${logro}
    <div class="rc-ctx"><b>Lo mejor</b><span>${esc(v.lo_mejor_es)}</span></div>
    <div class="reto"><span class="lbl">Tu reto para el próximo intento</span><span>${esc(v.reto_es)}</span></div>
    <div class="rc-ctx"><b>Una respuesta que podía ser más fuerte</b><span class="muted small">${esc(v.mejor.dijiste)}</span><span class="en">${esc(v.mejor.mejor_en)}</span><span class="muted small">Es un ejemplo: cambia los datos por los tuyos.</span><button class="replay" id="rcMejor">${IC.play}Escuchar</button></div>
    ${S.prueba ? `<details class="mas"><summary>Ver el detalle de mi puntaje</summary>${filas}${porque}</details>` : `${filas}<details class="mas"><summary>Ver por qué</summary>${porque}</details>`}
    <p class="muted small">Se evalúa el texto de lo que dijiste. La pronunciación no entra en este puntaje.</p>
  </div>`;
}
function showRecap(scene, ses, list, leave, hist = []) {
  const pronRecap = S.pronSesion || [];
  const users = hist.filter((t) => t.role === "user").length;
  if (scene.prep) window.Prep?.setHist(hist);
  const sinPase = S.sinPase, faltan = MIN_EVAL - users;
  // Un solo lugar para el recordatorio, el mismo aunque la evaluación llegue después y la pantalla se vuelva a pintar
  const extra = document.createElement("div"); extra.id = "recapExtra";
  let ev = users >= MIN_EVAL ? { loading: true } : { corta: true };
  const paint = () => { if (S.recapRender === render) render(); };
  const evaluate = async () => {
    ev = { loading: true }; paint();
    try {
      const r = await conTope(fnFetch("generar", { modo: "evaluar_escena", escena: scene.title, sesion: ses.id, desc: scene.desc || "", personaje: `${scene.name}, ${scene.who || ""}`, level: scene.nivel || S.level, turnos: hist }), TOPE_EVAL, "eval_tope");
      if (!r.ok) throw new Error("evaluar " + r.status);
      const j = await r.json();
      ev = { v: j.evaluacion, prev: j.previo }; anuncia(`Evaluación lista: ${j.evaluacion.puntaje} de 100`);
      ses.evaluacion = j.evaluacion;
      window.Datos?.saveSession(ses);
      store.set("retos", { ...store.get("retos", {}), [scene.title]: j.evaluacion.reto_es });
      logDebug("evaluación " + JSON.stringify(j.usage));
    } catch (e) { logDebug("evaluación falló " + (e?.message || e)); ev = { failed: true }; }
    paint();
  };
  function render() {
    const last = (scene.prep ? list.slice() : list.slice(-3)).reverse();   // en el simulacro aquí se ven todas
    const due = window.Datos ? Datos.due().length : 0;
    const scored = !!ev.v;
    const seguir = !!ev.corta && !scene.medicion && !sinPase && !S.pruebaAgotada;
    const seguirHTML = `<button class="primary wide" id="rcSeguir">Seguir · ${faltanTxt(faltan)} para tu evaluación</button>`;
    // Una sola acción principal, fija abajo; lo demás queda en el contenido
    const salida = scene.prep ? "Ver cómo te vendiste" : scene.medicion ? "Ver mi medición" : scene.returnTo ? "Volver a la lección" : "";
    const otra = `<button class="primary wide" id="rcAgain">${scored ? "Ensayar con este reto" : "Ensayar otra vez"}</button>`;
    const repaso = `<button class="primary wide" id="rcReview">Repasar ahora · ${due} ${due === 1 ? "pendiente" : "pendientes"}</button>`;
    const accion = seguir ? seguirHTML : salida || ev.loading ? "" : scored && !sinPase ? otra : due ? repaso : sinPase ? "" : otra;
    const segunda = (html, id) => (accion.includes(`id="${id}"`) ? "" : html.replace("primary", "ghost"));
    $("#recapBody").innerHTML = `<h1>${S.prueba && scored ? "Tu evaluación" : "Terminaste esta práctica"}</h1>
      <p class="muted">${esc(scene.title)}</p>
      ${evalHTML(ev)}${S.prueba && seguir ? seguirHTML : ""}
      ${window.Estudio?._sonidos?.(pronRecap) || ""}
      ${last.length ? `<h2>${scene.prep ? "Correcciones de tu inglés en el simulacro" : S.prueba ? (last.length === 1 ? "Tu error más importante" : `Tus ${last.length} errores más importantes`) : "Lo que más conviene repasar"}</h2>
        <div class="list">${last.map((c) => { const d = wordDiff(c.original, c.better); return `<div class="li"><span class="said">${d.said}</span><span class="fixed">${d.fixed}</span>${c.tip ? `<span class="meta">${esc(c.tip)}</span>` : ""}</div>`; }).join("")}</div>
        <p class="muted small">${S.prueba ? "Con tu acceso, estas frases quedan en tu cuaderno de errores y vuelven en tu repaso hasta que te salgan solas." : "Estas frases ya están en tu cuaderno de errores."}</p>`
      : list.failed ? `<p class="muted small">No pude revisar todas tus frases en esta práctica.</p>`
      : `<div class="proof good"><span class="ok">✓ Sin errores que corregir en esta práctica.</span></div>`}
      ${S.prueba ? pruebaCierreHTML(ev, seguir) : `${due ? segunda(repaso, "rcReview") : ""}${ev.loading || scene.medicion || sinPase ? "" : segunda(otra, "rcAgain")}`}`;
    const barra = $("#recapAct");
    barra.hidden = !!S.prueba;
    barra.innerHTML = S.prueba ? "" : `${accion}<button class="${!accion ? "primary" : "ghost"} wide" id="rcDone"${salida ? "" : ` aria-label="Volver al inicio"`}>${salida || "Inicio"}</button>`;
    barra.classList.toggle("una", !accion);
    if (!S.prueba) $("#recapBody").appendChild(extra);
    const off = () => { S.recapRender = null; stopSpeaking(); };
    const rv = $("#rcReview"); if (rv) rv.onclick = () => {
      off();
      const atras = $("#reviewBack"), rotulo = scene.returnTo && ({ prep: ["‹ Informe", "Volver al informe"], medicion: ["‹ Medición", "Volver a mi medición"] }[scene.returnTo.kind] || ["‹ Lección", "Volver a la lección"]);
      if (rotulo) { S.backTo = scene.returnTo; atras.textContent = "‹ Lección"; }   // Repaso.open() reconoce por este texto que hay a dónde volver
      Repaso.open();
      if (rotulo) { atras.textContent = rotulo[0]; atras.setAttribute("aria-label", rotulo[1]); }
    };
    // Vuelve a la misma conversación: el chat sigue en pantalla y la sesión se guarda con el mismo id
    const sg = $("#rcSeguir"); if (sg) sg.onclick = () => {
      off(); S.scene = scene; S.sesion = ses; S.history = hist; S.corrections = list; S.pronSesion = pronRecap;
      if (S.prueba) pruebaTurno(ses.turnos);   // el título cuenta lo que de verdad quedó respondido
      show("talk"); resumeSession();
    };
    const re = $("#rcEval"); if (re) re.onclick = evaluate;
    const m = $("#rcMejor"); if (m) m.onclick = () => speakEN(ev.v.mejor.mejor_en).catch(() => {});
    const ag = $("#rcAgain"); if (ag) ag.onclick = () => { off(); if (S.prueba) pruebaEscena(); else startScene(scene); };
    const dn = $("#rcDone"); if (dn) dn.onclick = () => { off(); leave(); };
    const en = $("#rcEntrar"); if (en) en.onclick = salirDePrueba;
    const rs = $("#rcReservar"); if (rs) rs.onclick = () => trackPrueba("reservar");
    if (S.prueba) { informeForm(scene, ev, list); retoEscuchaForm(); }
  }
  S.recapRender = render;
  render();
  $("#recapBody").scrollTop = 0;
  show("recap");
  if (!S.prueba && !scene.medicion) window.ofrecerHabito?.(extra);
  if (ev.loading) evaluate();
}

/* ---------------- métricas ---------------- */
function finishMetrics() {
  const m = S.turnMetrics; if (!m || !m.firstAudio) return;
  const row = {
    total: Math.round(m.firstAudio - m.speechEnd),
    stt: Math.round(m.sttDone - m.speechEnd),
    llm: m.firstToken ? Math.round(m.firstToken - m.sttDone) : null,
    tts: m.firstToken ? Math.round(m.firstAudio - m.firstToken) : null,
    at: Date.now(),
  };
  S.metrics.push(row); S.metrics = S.metrics.slice(-200); store.set("metrics", S.metrics);
  S.turnMetrics = null;
  renderDebug();
}
function pct(arr, p) { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))]; }
const debugLines = [];
function logDebug(t) { debugLines.push(new Date().toLocaleTimeString() + " " + t); if (debugLines.length > 40) debugLines.shift(); renderDebug(); }
function renderDebug() {
  const d = $("#debug"); if (d.hidden) return;
  const tot = S.metrics.map((m) => m.total);
  const last = S.metrics[S.metrics.length - 1];
  const u = S.usage;
  d.querySelector("pre").textContent =
`Latencia fin-de-habla → primer audio (n=${tot.length})
  mediana ${pct(tot, 0.5) ?? "–"} ms · p95 ${pct(tot, 0.95) ?? "–"} ms   (meta ≤1200 / ≤2000)
  último: total ${last?.total ?? "–"} = STT ${last?.stt ?? "–"} + Claude ${last?.llm ?? "–"} + TTS ${last?.tts ?? "–"}
Sesión: ${u.turns} turnos · STT ${u.sttSeconds.toFixed(0)} s enviados · TTS ${u.ttsChars} caracteres
Tokens Haiku: in ${u.haikuIn} (caché ${u.haikuCacheRead}) · out ${u.haikuOut}
Tokens Sonnet: in ${u.sonnetIn} · out ${u.sonnetOut}
Voces disponibles: ${S.availableVoices ? S.availableVoices.join(", ") : "sin verificar"}

${debugLines.join("\n")}`;
}

/* ---------------- sesión de conversación ---------------- */
let wakeLock = null;
async function keepAwake() { if (wakeLock && !wakeLock.released) return; try { wakeLock = await navigator.wakeLock?.request("screen"); } catch {} }
function releaseAwake() { const w = wakeLock; wakeLock = null; try { w?.release()?.catch?.(() => {}); } catch {} }

// Antes de empezar: qué vas a ensayar y tres frases que sirven en cualquier conversación
const RESCUE = [["Sorry, could you say that again?", "si no entendiste"], ["Let me think for a second.", "para ganar tiempo"], ["What I mean is…", "para decirlo de otra forma"]];
function briefHTML(scene) {
  const reto = store.get("retos", {})[scene.title];
  return `<div class="brief">
    <span class="lbl">Tu práctica</span>
    <strong>${esc(scene.title)}</strong>
    ${scene.desc ? `<span>${esc(scene.desc)}</span>` : ""}
    ${reto ? `<div class="reto"><span class="lbl">Tu reto en este intento</span><span>${esc(reto)}</span></div>` : ""}
    <span class="muted small">Hablas con ${esc(scene.name)}${scene.who ? `, ${esc(scene.who.replace(/\.+$/, ""))}` : ""}.</span>
    <span class="lbl" style="margin-top:6px">Frases que te sacan de apuros</span>
    <ul>${RESCUE.map(([en, es]) => `<li><span class="en">${esc(en)}</span> <span class="muted small">${es}</span></li>`).join("")}</ul>
  </div>`;
}
// Conversación de prueba sin cuenta
// Instagram borra los parámetros sin valor (?prueba): los enlaces de los reels y de la campaña «Laboratorio» también abren la prueba por su utm_campaign
const PRUEBA_URL = !!window.PRUEBA_URL;   // se decide en index.html, que pinta la pregunta antes de cargar la app
// ¿Viene de un video o un anuncio? Entonces la tarjeta nombra esa pregunta
const DE_VIDEO = (() => { const q = new URLSearchParams(location.search); return ["reels", "laboratorio"].includes(q.get("utm_campaign")) || q.has("fbclid") || q.has("ttclid") || /^(instagram|facebook|tiktok|ig|fb|meta)$/i.test(q.get("utm_source") || ""); })();
const PRUEBA_TURNOS = 5, PRUEBA_ESCENA = "recruiter", PRUEBA_NIVEL = "B1";
const PRUEBA_OPEN = "Hi, I'm Sarah. Tell me about a time you improved a process at work.";
const PRUEBA_ES = "Cuéntame de una vez que mejoraste un proceso en tu trabajo.";
const PRUEBA_AGOTADA = "Ya usaste la prueba gratis de hoy. Compra tu acceso para seguir practicando.";
const START_CAPTION = "Toca el círculo para hablar y permite el micrófono.";
const captionInicio = () => (modoManual() ? "Toca el círculo para empezar. Aquí tú decides cuándo terminas: habla con calma y toca Listo." : START_CAPTION);
// ya: la persona acaba de tocar «hablar» en otra pantalla, así que empieza en ese mismo toque
async function startScene(scene, { ya = false } = {}) {
  stopSpeaking();                         // también sube S.gen y corta lo que siguiera sonando
  coachQ.length = 0;
  S.scene = scene; S.history = []; S.retry = null; S.corrections = []; S.pronTurno = []; S.pronSesion = []; S.pruebaFin = false; S.pruebaCerrando = false; S.recapRender = null; S.lastCoachText = ""; S.avisoVozSistema = false; S.sinPase = null; S.salidaVista = false; S.pruebaAgotada = false; S.cookiesPend = false; quitarFallo(); quitarFinPase();
  turno.partes = []; turno.cerrando = false; turno.segmento = null; turno.cierre = null; turno.id++;
  preparing = false;                      // lo que aún se esté abriendo para la escena anterior no cambia los rótulos de esta
  $("#log").innerHTML = briefHTML(scene);
  $("#sceneName").textContent = scene.title;
  $("#sceneWho").textContent = [scene.name, scene.who].filter(Boolean).join(" · ");
  $("#settings").hidden = true;
  $("#typeBox").value = S.fraseSuelta?.id === scene.id ? S.fraseSuelta.t : "";   // la frase que no alcanzó a tener respuesta
  S.fraseSuelta = null;
  $("#typeBox").placeholder = "O escribe aquí si hay ruido";
  notice("");
  show("talk");
  if (!S.prueba && !vadNode && conDatos()) precargarModelo();
  setState("idle", captionInicio());
  if (ya) return begin();
}

/* Cada toque que abre el micrófono (empezar, activarlo, Continuar) toma un número. Varios toques comparten el mismo
   micrófono, pero solo el último decide al terminar: lo usa, lo apaga o avisa del fallo. Los anteriores no hacen nada. */
let aperturaMic = 0;
const sobraMic = () => { if (!unaVez) apagarMic(); };   // el repaso pudo quedarse con él mientras se abría
// Voz y micrófono a la vez: el permiso sale pegado al toque. Si uno falla, el micrófono no queda abierto
async function abrirVoz(token = azureToken()) {
  const n = aperturaMic;
  const voz = token.then(() => { if (!AZ.synth) makeSynth(); });
  voz.catch(() => {});
  const mic = vadNode ? vadNode.start() : startMic(avisoMic());   // al salir de una escena el micrófono queda en pausa
  try { await Promise.all([voz, mic]); }
  catch (e) {
    // Ya abierto: se apaga antes de pintar, para no decir «Tu turno: habla» sin oír. Aún abriéndose: al terminar
    const sobra = () => { if (n !== aperturaMic) return; sobraMic(); micLost = false; if (S.scene && S.state === "listening") setState("listening"); };
    if (vadNode && !micEnCurso) sobra();
    else Promise.resolve(mic).then(() => setTimeout(sobra), () => {});
    throw e;
  }
}
async function begin() {
  if (S.state !== "idle") return;
  const scene = S.scene;
  const freno = frenoPase(scene);   // no se pide el micrófono para algo que el servidor va a rechazar
  if (freno) { avisoPase(freno); return; }
  const n = ++aperturaMic;
  preparing = true;
  unlockAudio();                                  // iOS: debe ocurrir dentro del toque
  notice("");
  if (S.prueba) trackPrueba("toque");
  setState("thinking", S.prueba && !S.pruebaToken ? "Preparando tu entrevista…" : AVISO_MIC.voz());
  const apertura = () => {
    const gen = S.gen;
    // La primera vez que te toca, se dice cómo funciona el turno
    const turnoTxt = !S.prueba || !vadNode ? "" : modoManual() ? "Habla en inglés y toca Listo al terminar." : "Habla en inglés. Al quedarte en silencio, se envía.";
    player.onIdle = () => { if (gen === S.gen && S.state === "speaking") setState("listening", turnoTxt); };
    speakSentence(scene.open, gen);
  };
  try {
    if (S.prueba && !S.pruebaToken) {
      const ok = await paseListo();
      if (n !== aperturaMic || S.scene !== scene || ["idle", "paused"].includes(S.state)) return;   // saliste: no se pide el micrófono
      if (!ok) { preparing = false; if (S.state === "thinking") sinConexionPrueba(); return; }
    }
    await abrirVoz();
    if (n !== aperturaMic) return;
    if (S.prueba) trackPrueba("mic_ok");
    if (S.scene !== scene) { sobraMic(); return; }
    if (S.history.length) {                              // empezaste escribiendo mientras se abría: el micrófono queda listo
      if (S.state === "paused") vadNode?.pause(); else { keepAwake(); if (S.state === "listening") setState("listening"); }
      checkVoices();
      return;
    }
    if (S.state !== "thinking") { apagarMic(); return; }   // saliste mientras se preparaba
    keepAwake();
    checkVoices();
    openScene();
    if (S.sinPase) return;
    S.turnMetrics = null;
    setState("thinking", `${primerNombre()} va a hablar…`);
    apertura();
  } catch (e) {
    if (n !== aperturaMic) return;
    if (S.prueba) trackPrueba(("mic_" + (e?.name || e?.code || "error")).slice(0, 20));
    preparing = false;
    if (S.scene !== scene || (!S.history.length && S.state !== "thinking")) return;
    const nueva = !S.history.length;
    if (nueva) openScene();
    voiceFailed(e);                                        // después de abrir la escena, que limpia los avisos
    if (S.sinPase || !nueva) return;
    setState("listening", "");
    // Sin micrófono, la reclutadora igual pregunta en voz alta: se puede responder escribiendo
    const gen = S.gen, hablar = () => { if (AZ.synth && gen === S.gen && S.scene === scene && S.state === "listening") { S.turnMetrics = null; apertura(); } };
    if (AZ.synth) hablar(); else tokenEnCurso?.then(() => { if (!AZ.synth) makeSynth(); hablar(); }).catch(() => {});
  } finally { if (n === aperturaMic) preparing = false; }
}
// La escena queda abierta igual si empiezas hablando o escribiendo: cuenta la sesión y el personaje dice su primera frase.
function openScene() {
  S.usage = { haikuIn: 0, haikuOut: 0, haikuCacheRead: 0, sonnetIn: 0, sonnetOut: 0, turns: 0, sttSeconds: 0, ttsChars: 0 };
  S.cefrVotes = []; S.confs = []; S.sinPase = null; S.avisoVozCoach = false; quitarFinPase();
  S.sesion = window.Datos ? Datos.newSession(S.scene.title) : null;
  if (S.sesion && S.scene.returnTo?.kind === "lesson") S.sesion.leccion_id = S.scene.returnTo.id;   // si borras la lección, esta conversación se va con ella
  $("#pruebaPregunta")?.remove();   // la tarjeta de la primera pregunta se vuelve la burbuja de la conversación
  S.history.push({ role: "assistant", content: S.scene.open });
  addAyudas(addBubble("assistant", S.scene.open), S.scene.open, S.prueba ? PRUEBA_ES : undefined);
  // Consejo de audífonos en las 2 primeras conversaciones con micrófono, por cuenta: en un teléfono compartido la cuenta nueva también lo ve
  const kAud = "tipAudif:" + (S.session?.user?.id || "anon"), nAud = +store.get(kAud, 0);
  if (!S.prueba && vadNode && nAud < 2) { store.set(kAud, nAud + 1); notice("Consejo: con audífonos la app te entiende mejor.", "info", 8000); }
  if (S.pase && S.pase.segundos_total - S.pase.segundos_usados <= AVISO_SEG && S.pase.segundos_usados < S.pase.segundos_total) notice(`Te quedan ${durVozConv(S.pase.segundos_total - S.pase.segundos_usados)} en tu pase.`);
}
// La medición y la conversación final de una lección no gastan conversaciones del pase (el servidor las cuenta aparte).
const tipoChat = (sc) => (sc?.medicion ? "medicion" : sc?.returnTo?.kind === "lesson" ? "leccion" : undefined);
// Por qué no se puede empezar esta escena (null si se puede). Sin conversaciones siguen la medición y la lección; vencido o inactivo, nada
function frenoPase(sc) {
  const e = S.pase && estadoPase(S.pase);
  return S.sinPase || (!e?.fin ? null : e.vencido ? "vencido" : !e.agotado ? "inactivo" : tipoChat(sc) ? null : "agotado");
}
const paseMsg = (motivo) => (motivo === "vencido" ? "Tu pase de 30 días ya venció." : motivo === "inactivo" ? "Tu pase ya no está activo." : "Ya usaste todas las conversaciones de tu pase.") + " No se cobró nada más. En Tú → Tu pase ves cómo seguir.";
// Pase agotado o vencido: aviso fijo con el camino para seguir, no un error técnico
// La conversación se detiene: sin micrófono ni caja de texto, y la tarjeta queda abajo, donde la persona mira.
function avisoPase(motivo) {
  S.sinPase = motivo || "agotado";
  const n = $("#notice");
  n.dataset.kind = "warn";
  n.innerHTML = `<b>${esc(paseMsg(S.sinPase))}</b>`;
  n.hidden = false;
  if (!S.scene) return;
  try { pauseSession(""); } catch {}
  S.retry = null;   // «Repetirla yo» quedaba armado sobre una frase vieja
  for (const b of document.querySelectorAll("#log [data-retry], #log [data-again]")) b.disabled = true;
  setState("paused", "Tu pase no tiene conversaciones");
  $("#typeForm").hidden = true;
  let f = $("#paseFin");
  if (!f) { f = document.createElement("div"); f.id = "paseFin"; f.className = "pase-fin"; f.setAttribute("role", "status"); $("#talk .stage").after(f); }
  const titulo = S.sinPase === "vencido" ? "Tu pase de 30 días ya venció." : S.sinPase === "inactivo" ? "Tu pase ya no está activo." : "Se acabaron las conversaciones de tu pase.";
  f.innerHTML = `<b>${titulo}</b><span>No se cobró nada más. ${S.sinPase === "agotado" ? "Lo que practicaste quedó en tu repaso: puedes seguir repasándolo con voz hasta que venza tu pase." : "Lo que practicaste quedó guardado en tu repaso."}</span>` +
    (COMPRA_URL ? `<a class="primary wide" href="${esc(COMPRA_URL)}" target="_blank" rel="noopener">Comprar otro pase · suma 15 conversaciones y 30 días</a>${mismoCorreo()}` : "") +
    `<button class="ghost wide" id="paseFinBack">Volver al inicio</button>`;
  f.hidden = false;
  $("#paseFinBack").onclick = () => $("#backBtn").click();
  f.scrollIntoView?.({ block: "nearest" });
}
function quitarFinPase() { $("#paseFin")?.remove(); $("#typeForm").hidden = false; }
// Respuestas del servidor por pase o por tope diario, en palabras de la persona (null si no es ninguno de los dos)
function limiteMsg(j) {
  if (j?.error === "sin_horas" || j?.code === "sin_horas") return paseMsg(j.motivo);
  if (j?.error === "cuota_diaria") return "Llegaste al máximo de hoy para esto. Mañana puedes seguir.";
  return null;
}
// Quien compró el pase viene a preparar su entrevista: «Mis objetivos» le queda dentro de «Cuenta y ajustes»
function marcarPase(hay) {
  document.body.classList.toggle("con-pase", hay);
  const g = $("#goalsBtn"), caja = $(hay ? "#ajustesMas" : "#tuTiles");
  if (g.parentElement !== caja) caja.append(g);
}
// Enlace de pago de Hotmart. Black Friday (USD 15) hasta el 27-nov a las 23:59 de Colombia; desde el 28, el precio regular (USD 27).
const BF_FIN = Date.parse("2026-11-28T00:00:00-05:00");
const enBF = () => Date.now() < BF_FIN;
// Lleva a Hotmart la campaña de la landing (src) y la visita (sck), igual que el botón de la landing
const COMPRA_URL = (() => {
  const base = enBF() ? "https://pay.hotmart.com/Q108477434E?off=tero3dlt" : "https://pay.hotmart.com/Q108477434E?off=i760w6y0";
  let u = {}; try { u = JSON.parse(sessionStorage.getItem("espera:utm") || "{}"); } catch {}
  const src = String(u.utm_campaign || u.utm_source || (u.fbclid ? "meta" : u.gclid ? "google" : u.ttclid ? "tiktok" : "app")).toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 40) || "app";
  let sid = ""; try { sid = sessionStorage.getItem("espera:sid") || ""; } catch {}
  return `${base}&src=${encodeURIComponent(src)}${sid ? `&sck=${encodeURIComponent(sid.slice(0, 40))}` : ""}`;
})();
// En Hotmart hay que pagar con el correo de la cuenta: con otro correo se crea una cuenta nueva y este pase no suma nada
const mismoCorreo = () => { const e = S.session?.user?.email; return e ? `<span class="muted small">Paga con el mismo correo de tu cuenta, <b>${esc(e)}</b>, para que se sume a este pase.</span>` : ""; };
const INTERNO = (() => { try { return localStorage.getItem("sala:interno") === "1"; } catch { return false; } })();
const COMPRA_TXT = enBF() ? "Black Friday: USD 15 por 30 días (regular USD 27)" : "Empieza hoy · USD 27 por 30 días";
// El pase se gasta por respuesta (80 s fijos cada una, en la base); se muestra en conversaciones de 15 respuestas
const SEG_RESPUESTA = 80, RESP_CONVERSACION = 15, SEG_CONVERSACION = SEG_RESPUESTA * RESP_CONVERSACION;
// Redondeado: con una sola respuesta usada decía «te quedan 14 de 15» (auditoría 14-nov)
const conversaciones = (seg) => Math.round(seg / SEG_CONVERSACION);
const durVozConv = (seg) => { const n = conversaciones(seg); return n >= 1 ? `${n} ${n === 1 ? "conversación" : "conversaciones"}` : `${Math.floor(seg / SEG_RESPUESTA)} respuestas`; };
const AVISO_DIAS = 3, AVISO_SEG = 2 * SEG_CONVERSACION;   // avisar antes de que se acabe: 3 días o 2 conversaciones
// Días de calendario hasta la fecha (0 = hoy, 1 = mañana): «vence en 2 días» debe coincidir con la fecha que se muestra
const diasHasta = (iso, ahora = Date.now()) => { const d = new Date(iso), h = new Date(ahora); return Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(h.getFullYear(), h.getMonth(), h.getDate())) / 864e5); };
const cuandoVence = (dias) => dias <= 0 ? "hoy" : dias === 1 ? "mañana" : `en ${dias} días`;
const durVoz = (seg) => { const h = Math.floor(seg / 3600), m = Math.floor((seg % 3600) / 60); return h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min`; };
// Estado del pase en palabras: lo usan la tarjeta de Tú y el aviso de Hoy
function estadoPase(p, ahora = Date.now()) {
  const seg = Math.max(0, p.segundos_total - p.segundos_usados);
  const vence = Date.parse(p.vence), dias = diasHasta(p.vence, ahora);
  const fin = new Date(p.vence).toLocaleDateString("es", { day: "numeric", month: "long" });
  if (p.activo === false) return { fin: true, corto: "Tu pase ya no está activo", hoy: "Tu pase ya no está activo. No se cobró nada más." };
  if (ahora >= vence) return { fin: true, vencido: true, dia: fin, corto: `Terminó el ${fin}`, hoy: `Tu pase terminó el ${fin}. No se cobró nada más.` };
  if (seg < SEG_RESPUESTA) return { fin: true, agotado: true, corto: "Usaste todas tus conversaciones con voz", hoy: `Usaste todas las conversaciones de tu pase. Tus preguntas, historias, repaso con voz y lecciones siguen abiertos hasta el ${fin}.` };
  const corto = `Te quedan ${durVozConv(seg)} · hasta el ${fin}`;
  if (dias <= AVISO_DIAS) return { alerta: true, corto, hoy: `Tu pase vence ${cuandoVence(dias)} y te quedan ${durVozConv(seg)}. No se renueva solo.` };
  if (seg <= AVISO_SEG) return { alerta: true, corto, hoy: `Te quedan ${durVozConv(seg)} en tu pase (hasta el ${fin}).` };
  return { corto, hoy: corto };
}
// Sin fila no hay tope y no se muestra nada
async function leerPase() {
  const { data, error } = await sb.from("pases").select("segundos_total,segundos_usados,vence,activo").maybeSingle();
  if (error) throw error;
  S.pase = data || null;
  TODAY.pase = S.pase; TODAY.falloPase = false;
  store.set("conPase", !!data);
  marcarPase(!!data);
  pintarPase();
}
// El pase en la pestaña Tú: una frase, lo que queda en la barra y, plegadas, las reglas
function pintarPase() {
  const tile = $("#paseTile"), conv = $("#convPase"), p = S.pase, e = p && estadoPase(p);
  tile.hidden = !p;
  conv.hidden = !e?.fin; conv.textContent = e?.fin ? e.hoy : "";   // en Conversar, una línea; las tarjetas siguen ahí
  if (!p) return;
  const seg = Math.max(0, p.segundos_total - p.segundos_usados), cerrado = !!e.fin && !e.agotado, decidir = !!(e.alerta || e.fin);
  const queda = e.fin ? 0 : Math.round((seg / p.segundos_total) * 100);
  $("#paseNow").textContent = e.corto;
  $("#paseHoras").innerHTML = e.fin ? esc(e.hoy) : `Te quedan <b>${durVozConv(seg)}</b> con voz hasta el ${new Date(p.vence).toLocaleDateString("es", { day: "numeric", month: "long" })}. Repasar, estudiar y medir tu avance no las gasta.`;
  $("#paseBarra").hidden = cerrado;
  $("#paseBarra i").style.width = queda + "%";
  $("#paseBarra").setAttribute("aria-label", `Te queda el ${queda} % de tus conversaciones con voz`);
  $("#paseCompra").innerHTML = decidir ? Sala.compraHTML() : "";
  $("#paseReglas").hidden = cerrado;
  $("#paseOtro").innerHTML = decidir ? "" : `<a href="${esc(COMPRA_URL)}" target="_blank" rel="noopener">Comprar otro pase</a> ${mismoCorreo()}`;
  if (decidir && !tile.dataset.visto) { tile.dataset.visto = "1"; tile.open = true; }   // hay algo que decidir: el detalle ya está a la vista
}
/* Pagar ocurre en otra pestaña: al volver se mira el pase otra vez. Hotmart puede tardar en avisar, así que a
   quien acaba de tocar «Comprar» se le revisa cada 10 s durante 5 minutos. */
let compraTocada = false, revisando = 0;
document.addEventListener("click", (e) => { if (e.target.closest?.('a[href^="https://pay.hotmart.com"]')) compraTocada = true; });
async function revisarPase(hasta = Date.now() + 300_000) {
  clearTimeout(revisando);
  const antes = S.pase, e = antes && estadoPase(antes);
  if (!e || !(e.fin || e.alerta || S.sinPase)) return;
  try { await conTope(leerPase(), TOPE_HOY, "pase_tope"); } catch {}
  const p = S.pase;
  if (p && (p.vence !== antes.vence || p.segundos_total !== antes.segundos_total || p.activo !== antes.activo)) { compraTocada = false; paseRenovado(); return; }
  if (compraTocada && !document.hidden && Date.now() < hasta) revisando = setTimeout(() => revisarPase(hasta), 10_000);
}
// El pase volvió a servir: se quita el bloqueo de donde esté la persona, sin recargar
function paseRenovado() {
  const bloqueada = S.sinPase; S.sinPase = null;
  if (S.scene && bloqueada && !frenoPase(S.scene)) {
    quitarFinPase();
    const abierta = S.history.length > 0;
    setState(abierta ? "paused" : "idle", abierta ? "" : captionInicio());
    notice("Tu pase ya está activo. Puedes seguir.", "info", 8000);
  }
  if (pantallaVisible() === "study" && $('#studyBody a[href^="https://pay.hotmart.com"]')) window.Prep?.open();
  renderToday();
}
// Botón para ver u ocultar lo escrito en los campos de contraseña
function ojoClave(raiz) {
  for (const campo of raiz.querySelectorAll('input[type="password"]')) {
    const caja = document.createElement("div");
    caja.className = "pwbox";
    campo.replaceWith(caja);
    const ojo = document.createElement("button");
    ojo.type = "button";
    ojo.className = "pweye";
    const pinta = () => {
      const visible = campo.type === "text", texto = visible ? "Ocultar contraseña" : "Mostrar contraseña";
      ojo.innerHTML = `<svg aria-hidden="true"><use href="#${visible ? "i-eye-off" : "i-eye"}"/></svg>`;
      ojo.setAttribute("aria-label", texto);
      ojo.title = texto;
    };
    ojo.onclick = () => { campo.type = campo.type === "password" ? "text" : "password"; pinta(); };
    campo.form?.addEventListener("submit", () => { campo.type = "password"; pinta(); });   // nunca queda a la vista al entrar
    pinta();
    caja.append(campo, ojo);
  }
}
const EN_IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
// Dónde se activa el micrófono según cómo se abrió la app: la instalada no tiene barra de dirección
function micBloqueado() {
  const donde = matchMedia("(display-mode: standalone)").matches || navigator.standalone ? "Actívalo en los ajustes del teléfono para esta app"
    : EN_IOS ? "Toca el menú de la página en la barra de dirección → Ajustes del sitio web → Micrófono → Permitir"
    : "Toca el ícono junto a la dirección → Permisos → Micrófono → Permitir";
  return `El micrófono está bloqueado. ${donde}, y luego toca el círculo. Si ya lo permitiste y no abre, recarga la página. O escribe tu respuesta abajo: también cuenta.`;
}
function voiceFailed(e) {
  logDebug("inicio falló " + JSON.stringify(e) + " " + (e?.message || ""));
  if (e?.code === "sin_horas") { avisoPase(e.motivo); return; }
  if (e?.code === "prueba_agotada") { notice(PRUEBA_AGOTADA); pruebaAgotadaEnLog(); return; }
  const causa = e?.code || (e?.message === "lib_voz" ? "lib_voz" : e?.name) || "error";
  window.Fallos?.registrar("voz", "microfono", causa, e?.message);
  if (EN_APP) notice(AVISO_APP);
  else if (causa === "NotAllowedError") notice(micBloqueado());
  else if (causa === "NotFoundError") notice("No encontré un micrófono. Conecta unos audífonos con micrófono o escribe abajo.");
  else if (["mic_tope", "vad_tope", "lib_voz"].includes(causa)) notice("El micrófono tardó en abrir. Toca el círculo para intentarlo otra vez o escribe abajo.");
  else notice("La voz no está disponible por ahora. Puedes escribir abajo.");
}
// Empezaste escribiendo y ahora quieres hablar
async function enableMic() {
  const scene = S.scene, gen = S.gen, n = ++aperturaMic;
  preparing = true;
  unlockAudio();
  notice("");
  setState("thinking", AVISO_MIC.voz());
  let fallo = null;
  try { await abrirVoz(); } catch (e) { fallo = e; }
  if (n !== aperturaMic) return;
  preparing = false;
  if (S.scene !== scene) { sobraMic(); return; }
  if (fallo) voiceFailed(fallo);
  if (S.state === "paused") { try { vadNode?.pause(); } catch {} return; }
  if (!fallo) { keepAwake(); checkVoices(); }
  if (S.gen === gen || S.state === "listening") setState("listening", "");   // si escribiste mientras tanto, ese turno sigue su curso
}

function countWords(t) { return (String(t).match(/[A-Za-zÀ-ÿ']+/g) || []).length; }
function saveSessionNow() {
  if (!S.sesion || !window.Datos || !S.sesion.turnos) return;
  if (!S.prueba) store.set("practicaHoy", dayKey());   // la prueba no cuenta: al comprar, Hoy empieza por la primera pregunta
  const u = S.usage;
  const since = Date.parse(S.sesion.inicio);
  const votes = S.cefrVotes.reduce((m, v) => (m[v] = (m[v] || 0) + 1, m), {});
  Object.assign(S.sesion, {
    fin: new Date().toISOString(),
    stt_segundos: Math.round(u.sttSeconds), tts_caracteres: u.ttsChars,
    tokens: { haiku_in: u.haikuIn, haiku_out: u.haikuOut, haiku_cache: u.haikuCacheRead, sonnet_in: u.sonnetIn, sonnet_out: u.sonnetOut, confianza: S.confs || [], pron: window.Estudio?._pronResumen?.(S.pronSesion || []) || null, nivel_escena: S.scene?.nivel || S.level },
    latencias: S.metrics.filter((m) => m.at >= since).map((m) => m.total),
    nivel_estimado: Object.keys(votes).sort((a, b) => votes[b] - votes[a])[0] || null,
  });
  Datos.saveSession(S.sesion);
}

// Lo que ibas diciendo no se pierde al pausar (una llamada, «Pausa», «Terminar»): queda como parte de tu turno
function rescatarVoz() {
  const s = stt || turno.cierre;
  if (!s || s.discard || unaVez || S.retry || (S.state !== "hearing" && !turno.cerrando)) return;
  const t = [...s.parts, s.partial].join(" ").trim();
  const bot = [...S.history].reverse().find((x) => x.role === "assistant")?.content;
  if (countWords(t) < 2 || (s.overTTS && (isEcho(t, bot) || isEcho(t, S.lastCoachText)))) return;
  turno.partes.push(t); s.rescatado = t;
}
function pauseSession(msg) {
  rescatarVoz();
  saveSessionNow();
  stopSpeaking();
  if (stt) { stt.discard = true; closeStt(); }
  try { vadNode?.pause(); } catch {}
  releaseAwake();
  // Escena sin abrir: no hay conversación que continuar, se vuelve a la entrada
  if (S.scene && !S.history.length) setState("idle", captionInicio()); else setState("paused", msg || "");
}
async function resumeSession() {
  if (S.sinPase && S.scene) { avisoPase(S.sinPase); return; }   // «Continuar» reabría el micrófono con el pase agotado
  $("#pruebaSalida")?.remove();
  if (S.scene && !S.history.length) { setState("idle", captionInicio()); return; }
  // Sesión escrita (sin micrófono): no hay audio que revisar
  const abriendo = !!micEnCurso && !vadNode;   // pausaste mientras se abría: se sigue con ese mismo micrófono
  const reconstruir = !abriendo && (micLost || (!!vadNode && audioDanado()));
  if (reconstruir) reiniciarAudio();
  unlockAudio();
  azureToken().catch(() => {});           // tras un rato en segundo plano el token puede haber vencido
  keepAwake();
  notice("");
  if (reconstruir || abriendo) {
    micLost = false;
    const scene = S.scene, gen = S.gen, n = ++aperturaMic;
    preparing = true;
    setState("thinking", AVISO_MIC.voz());
    let fallo = null;
    try { await abrirVoz(conTope(azureToken(), TOPE_MIC, "token_tope")); } catch (e) { fallo = e; }
    if (n !== aperturaMic) return;
    preparing = false;
    if (S.scene !== scene) { sobraMic(); return; }
    if (fallo) voiceFailed(fallo);
    if (["paused", "idle"].includes(S.state)) { try { vadNode?.pause(); } catch {} return; }
    if (S.gen === gen) seguirTurno(); else if (S.state === "listening") setState("listening");   // si escribiste mientras tanto, ese turno sigue su curso
    return;
  }
  try { vadNode?.start(); } catch {}
  seguirTurno();
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (S.scene && !["idle", "paused"].includes(S.state)) pauseSession("Pausé la conversación al salir de la app. Toca Continuar.");
    return;
  }
  if (!S.session) return;
  revisarPase();
  pintarPase();   // el pase pudo vencer mientras la app estaba abierta
  if (!$("#home").hidden) renderToday();
  if (!$("#home").hidden && Date.now() - TODAY.visto > 600_000) renderHome();   // la app quedó abierta desde antes: Hoy se pone al día
});
addEventListener("online", () => { if (S.session && TODAY.fallo && !$("#home").hidden) renderHome(); });

async function checkVoices() {
  try {
    const r = await fetch(`https://${AZ.region}.tts.speech.microsoft.com/cognitiveservices/voices/list`, { headers: { Authorization: "Bearer " + AZ.token } });
    if (!r.ok) return;
    const list = await r.json();
    const names = new Set(list.map((v) => v.ShortName));
    S.availableVoices = window.VOICE_CANDIDATES.filter((v) => names.has(v));
    renderDebug(); renderVoicePicker();
  } catch {}
}

/* ---------------- pantallas ---------------- */
// Escenas personales (de «Mis objetivos» o «Crea tu escena», guardadas en el perfil del usuario) + las universales
function allScenes() { return [...store.get("myScenes", []), ...store.get("customScenes", []), ...window.SCENES]; }
// Escenas de fábrica que alguien ocultó en este equipo cuando se podía: se pueden volver a mostrar
const ocultas = () => new Set(store.get("escenasOcultas", []));
function visibleScenes() { const o = ocultas(); return allScenes().filter((s) => !o.has(s.id)); }
// Conversar funciona igual que Tus lecciones: en celular se desliza la tarjeta propia (Nombre y Borrar);
// en computador esas acciones van como íconos al lado. Las ocultas se recuperan con «Mostrar ocultas (N)» al final de la lista.
let verOcultas = false;
const tactil = matchMedia("(pointer: coarse)").matches;
const ETQ = { editar: "Nombre", borrar: "Borrar" };
const ARIA = { editar: "Cambiar el nombre de la escena", borrar: "Borrar la escena" };
const ICO = { editar: "pen", borrar: "trash" };
// Deslizar (escenas en Conversar y Tus lecciones): la fila .desliza tiene detrás .sfondo con las acciones y delante el contenido.
function cerrarDeslizadas(salvo) {
  for (const r of document.querySelectorAll(".desliza.abierta")) if (r !== salvo) { r.classList.remove("abierta"); if (r._dz) r._dz.style.transform = ""; }
}
document.addEventListener("touchstart", (e) => { if (!e.target.closest?.(".desliza.abierta")) cerrarDeslizadas(); }, { passive: true });
// Solo un gesto claramente horizontal mueve la tarjeta; uno vertical deja desplazar la lista (touch-action: pan-y)
function deslizable(row, frente = ".scene", alAbrir) {
  const c = row.querySelector(frente), fondo = row.querySelector(".sfondo");
  row._dz = c;
  let x0 = 0, y0 = 0, dx = 0, base = 0, modo = null;
  const fin = () => {
    row.classList.remove("moviendo"); c.style.transition = "";
    if (modo !== "h") return;
    const abrir = dx < -fondo.offsetWidth / 2;
    row.classList.toggle("abierta", abrir);
    c.style.transform = abrir ? `translateX(${-fondo.offsetWidth}px)` : "";
    if (abrir) alAbrir?.();
    row.dataset.recien = "1"; setTimeout(() => delete row.dataset.recien, 350);   // el toque que suelta no inicia la escena
  };
  row.addEventListener("touchstart", (e) => {
    const t = e.touches[0]; x0 = t.clientX; y0 = t.clientY; dx = 0; modo = null;
    base = row.classList.contains("abierta") ? -fondo.offsetWidth : 0;
  }, { passive: true });
  row.addEventListener("touchmove", (e) => {
    const t = e.touches[0], mx = t.clientX - x0, my = t.clientY - y0;
    if (!modo) {
      if (Math.abs(mx) < 10 && Math.abs(my) < 10) return;
      modo = Math.abs(mx) > Math.abs(my) * 1.5 ? "h" : "v";
      if (modo === "h") { cerrarDeslizadas(row); row.classList.add("moviendo"); c.style.transition = "none"; }
    }
    if (modo !== "h") return;
    dx = Math.min(0, Math.max(-fondo.offsetWidth - 24, base + mx));
    c.style.transform = `translateX(${dx}px)`;
  }, { passive: true });
  row.addEventListener("touchend", fin);
  row.addEventListener("touchcancel", fin);
}
function renderHome() {
  const card = (s) => `
    <button class="scene" data-id="${esc(s.id)}">
      ${avatar(s.name)}
      <span class="sc"><span class="t">${esc(s.title)}</span>
      <span class="who">${esc([s.name, s.who].filter(Boolean).join(" · "))}</span>
      <span class="d">${esc(s.desc)}</span></span>
    </button>`;
  const propias = new Set(store.get("myScenes", []).map((s) => s.id)), o = ocultas();
  const accionesDe = (s) => (propias.has(s.id) ? ["editar", "borrar"] : o.has(s.id) ? ["mostrar"] : []);
  const texto = (a, s) => `<button class="sbtn sa-${a}" data-a="${a}" aria-label="${ARIA[a]} ${esc(s.title)}">${ETQ[a]}</button>`;
  const icono = (a, s) => (a === "mostrar"
    ? `<button class="ghost smostrar" data-a="mostrar" aria-label="Volver a mostrar ${esc(s.title)}">Mostrar</button>`
    : `<button class="lpen${a === "borrar" ? " lbin" : ""}" data-a="${a}" aria-label="${ARIA[a]} ${esc(s.title)}" title="${ETQ[a]}">${icon(ICO[a])}</button>`);
  const fila = (s) => {
    const acc = accionesDe(s), oculta = o.has(s.id);
    const desliza = tactil && acc.length && !oculta;   // una oculta muestra «Mostrar» a la vista, también en celular
    return `<div class="srow${desliza ? " desliza" : ""}${oculta ? " oculta" : ""}" data-id="${esc(s.id)}">`
      + (desliza ? `<div class="sfondo">${acc.map((a) => texto(a, s)).join("")}</div>` : "")
      + card(s) + (desliza || !acc.length ? "" : `<div class="sacc">${acc.map((a) => icono(a, s)).join("")}</div>`) + `</div>`;
  };
  const visibles = visibleScenes(), escondidas = allScenes().filter((s) => o.has(s.id));
  if (!escondidas.length) verOcultas = false;
  const lista = verOcultas ? [...visibles, ...escondidas] : visibles;
  $("#scenes").innerHTML = (tactil && visibles.some((s) => accionesDe(s).length) && !store.get("pistaDeslizar", false) ? `<p class="muted small lpista">Desliza tus escenas para cambiar su nombre o borrarlas.</p>` : "")
    + (lista.length ? lista.map(fila).join("") : `<p class="muted small">${escondidas.length ? "Ocultaste todas las escenas." : "No tienes escenas. Crea una con «+ Crea tu escena»."}</p>`)
    + (escondidas.length ? `<button class="linklike" id="verOcultas">${verOcultas ? "Esconder las ocultas" : `Mostrar ocultas (${escondidas.length})`}</button>` : "");
  $("#verOcultas") && ($("#verOcultas").onclick = () => { verOcultas = !verOcultas; renderHome(); });
  for (const b of $("#scenes").querySelectorAll("[data-a]")) b.onclick = () => {
    const row = b.closest(".srow"), id = row.dataset.id, s = allScenes().find((x) => x.id === id);
    if (b.dataset.a === "mostrar") { store.set("escenasOcultas", [...ocultas()].filter((x) => x !== id)); renderHome(); }
    else if (b.dataset.a === "editar") renombrarEscena(row, s);
    else confirmarBorrarEscena(row, s);
  };
  // Usar el gesto una vez (aquí o en Tus lecciones) basta para aprenderlo: la pista ya no vuelve
  for (const r of $("#scenes").querySelectorAll(".srow.desliza")) deslizable(r, ".scene", () => { store.set("pistaDeslizar", true); $("#scenes .lpista")?.remove(); });
  for (const b of $("#scenes").querySelectorAll(".scene[data-id]")) b.onclick = () => {
    const row = b.closest(".srow");
    if (row.dataset.recien) return;                                             // recién soltaste un deslizamiento
    if (row.classList.contains("abierta")) { cerrarDeslizadas(); return; }     // con las acciones a la vista, tocar las cierra
    startScene(allScenes().find((s) => s.id === b.dataset.id));
  };
  paintNivel();
  const t = store.get("lastTest", null);
  $("#levelNow").textContent = t ? `Tu nivel: ${t.nivel} · test del ${new Date(t.fecha).toLocaleDateString("es-CO", { day: "numeric", month: "short" })}` : `Nivel ${S.level} · sin test todavía`;
  $("#goalsNow").textContent = window.Estudio?.goalsSummary?.() || "Para qué quieres el inglés";
  marcarPase(store.get("conPase", false));
  $("#rateSel").value = String(S.rate);
  $("#bargeChk").checked = S.bargeIn;
  $("#corrChk").checked = S.voiceCorr;
  paintPrefs();
  renderReviewCount();
  renderReminder();
  cargarHoy();
}
// Cambiar el nombre de una escena propia (se guarda en el perfil: vale en todos tus equipos)
function renombrarEscena(row, s) {
  row.className = "srow editing";
  row.innerHTML = `<input class="lname" maxlength="80" value="${esc(s.title)}" aria-label="Nombre de la escena">
    <div class="lname-btns"><button class="primary" data-b="si">Guardar</button><button class="ghost" data-b="no">Cancelar</button></div>
    <p class="small lname-err" role="alert"></p>`;
  const inp = row.querySelector("input"), si = row.querySelector('[data-b="si"]');
  inp.focus();
  row.querySelector('[data-b="no"]').onclick = () => renderHome();
  const guardar = async () => {
    const t = inp.value.trim();
    if (!t) { row.querySelector(".lname-err").textContent = "Escribe un nombre."; return; }
    if (t === s.title) return renderHome();
    si.disabled = true;
    try { await Estudio.renombrarEscena(s.id, t); } catch {
      si.disabled = false; row.querySelector(".lname-err").textContent = "No se pudo guardar. Revisa tu conexión e intenta de nuevo."; return;
    }
    renderHome();
  };
  si.onclick = guardar;
  inp.onkeydown = (e) => { if (e.key === "Enter") guardar(); else if (e.key === "Escape") renderHome(); };
}
// Borrar una escena propia la quita del perfil (todos tus equipos). Lo que ya practicaste con ella se queda.
function confirmarBorrarEscena(row, s) {
  row.className = "srow editing";
  row.innerHTML = `<p class="small" style="margin:0">¿Borrar <b>${esc(s.title)}</b>? No se puede deshacer. Tus conversaciones y las frases de tu cuaderno se quedan.</p>
    <div class="lname-btns"><button class="ldanger" data-b="si">Sí, borrar</button><button class="ghost" data-b="no">Cancelar</button></div>
    <p class="small lname-err" role="alert"></p>`;
  row.querySelector('[data-b="no"]').onclick = () => renderHome();
  const si = row.querySelector('[data-b="si"]');
  si.onclick = async () => {
    si.disabled = true;
    try { await Estudio.borrarEscena(s.id); } catch {
      si.disabled = false; row.querySelector(".lname-err").textContent = "No se pudo borrar. Revisa tu conexión e intenta de nuevo."; return;
    }
    renderHome();
  };
}
function renderReviewCount() {
  if (!window.Datos) return;
  const due = Datos.due().length, total = Datos.all().length;
  $("#reviewNow").textContent = due ? `${frases(due)} por repasar · ${minRepaso(due)} min` : total ? `${frases(total)} · al día` : "Se llena con los errores de tus conversaciones";
  $("#reviewBtn").classList.toggle("sig", due > 0);
  renderToday();
}
/* ---------------- «Hoy»: lo que toca practicar ---------------- */
const dayKey = (d = new Date()) => d.toLocaleDateString("en-CA");
// pase: fila, null (sin pase) o undefined (aún no se sabe). prep: lo que devuelve Prep.siguiente(). hablo: alguna vez respondió
const TODAY = { cargado: false, fallo: false, falloPase: false, visto: 0, pase: undefined, prep: null, hablo: null, hoy: false, min: 0, racha: 0, dias: 0, lesson: null, med: null };
const HOY = {};   // qué hace cada botón de Hoy, según lo último que se pintó
const TRABAJO = ["recruiter", "hiring-manager", "salary"];
// Una escena por día, en rotación; primero las personales. Con pase o sin haber practicado nunca, una de trabajo
function sceneOfDay() {
  const all = visibleScenes(); if (!all.length) return null;
  const mine = all.filter((s) => s.custom), trabajo = all.filter((s) => TRABAJO.includes(s.id));
  const pool = mine.length ? mine : (TODAY.pase || !yaHablo()) && trabajo.length ? trabajo : all;
  const n = Math.floor((Date.now() - new Date().getTimezoneOffset() * 60000) / 864e5);
  return pool[n % pool.length];
}
// practicaHoy: acaba de hablar en este teléfono y quizá aún no se ha subido. De los días anteriores responde el servidor
const yaHablo = () => !!TODAY.hablo || store.get("practicaHoy", "") === dayKey();
const hechoHoy = () => TODAY.hoy || store.get("practicaHoy", "") === dayKey();
const frases = (n) => `${n} ${n === 1 ? "frase" : "frases"}`;
const minRepaso = (n) => Math.max(1, Math.round(n * 25 / 60));   // unos 25 s por frase (estimado: decirla, ver la respuesta y calificar)
// La primera respuesta: la pregunta que abre toda entrevista, sin el «¿es buen momento?» que se contestaba con un «yes»
const primeraEscena = () => ({ ...window.SCENES.find((s) => s.id === "recruiter"), open: "Hi, this is Sarah from the recruiting team. Let's start: tell me a little about yourself and what you do." });
// La única acción naranja de Hoy. Sale del estado real de la persona; el orden de los casos es el orden de prioridad
function accionHoy(due) {
  const p = TODAY.pase, e = p ? estadoPase(p) : null, prep = TODAY.prep, hayPase = p === undefined ? store.get("conPase", false) : !!p;
  const repaso = { k: "review", t: `Repasa ${frases(due)} · ${minRepaso(due)} min`, s: "Tus errores, antes de que se olviden.", btn: "Repasar ahora", go: () => Repaso.open() };
  const carpeta = (t, s, btn) => ({ k: "prep", t, s, btn, go: () => Prep.open() });
  // Sin poder confirmar el pase no se dice que terminó: pudo renovarlo
  if (e?.fin && !e.agotado && !TODAY.falloPase) return { k: "compra", t: e.vencido ? `Tu pase terminó el ${e.dia}` : e.corto, s: "Tu carpeta, tus respuestas y tu cuaderno siguen guardados. No se cobró nada más.", html: Sala.compraHTML() };
  if (prep?.estado === "creando") return carpeta("Estamos armando tu carpeta", "Mientras termina, puedes responder la primera pregunta.", "Ver el avance");
  if (TODAY.hablo === false && !yaHablo() && !e?.agotado) return { k: "primera", t: "Responde tu primera pregunta", s: "Sarah, una reclutadora, te pide que te presentes. Responde en inglés, aunque sea corto, y ves tu corrección en español.",
    btn: "Hablar ahora", nota: `Usa el micrófono; también puedes escribir.${hayPase ? " Cada respuesta cuenta en tu pase." : ""}`, go: () => startScene(primeraEscena(), { ya: true }) };
  if (prep?.estado === "listo" && prep.tipo === "pregunta") {
    const d = prep.fecha ? diasHasta(prep.fecha.slice(0, 10) + "T00:00:00") : -1;
    return { k: "pregunta", t: e?.agotado ? "Sigue practicando: esto no gasta conversaciones" : d < 0 ? "Sigue con tu entrevista" : `Tu entrevista es ${cuandoVence(d)}`, s: prep.cargo || "", en: prep.en,
      btn: "Responder esta pregunta", nota: hayPase && !e?.agotado ? "No gasta conversaciones de tu pase." : "", go: () => Prep.responder(prep.id, prep.iniciado) };
  }
  if (e?.agotado) return due ? repaso : prep ? carpeta("Sigue practicando: esto no gasta conversaciones", "Mejora tus respuestas y completa tus historias.", "Abrir mi carpeta")
    : carpeta("Arma tu carpeta de entrevista", "Con tu hoja de vida y el cargo salen tus preguntas y tus historias. Practicarlas no gasta conversaciones.", "Armar mi carpeta");
  if (prep?.estado === "listo") return carpeta("Te falta la entrevista completa", "Tus preguntas ya convencen. Ahora respóndelas seguidas en el simulacro.", "Ir al simulacro");
  if (hayPase) return carpeta("Prepara tu entrevista", "Con tu hoja de vida y el cargo armamos tus preguntas y tus historias para practicar.", "Empezar");
  const s = sceneOfDay();
  if (due && (hechoHoy() || !s)) return repaso;
  if (s) return { k: "scene", t: `Conversa: ${s.title}`, s: s.desc || "", btn: "Hablar ahora", nota: "Usa el micrófono; también puedes escribir.", go: () => startScene(sceneOfDay(), { ya: true }) };
  return { k: "crear", t: "Crea tu primera escena", s: "Describe la situación que quieres practicar y te creamos el personaje.", btn: "Crear mi escena", go: () => Estudio.scene() };
}
// Solo se toca la página si cambió algo: repintar lo mismo se comería un toque a medio dar
const pintar = (el, html) => { if (el._html !== html) { el._html = html; el.innerHTML = html; } };
function renderToday() {
  const el = $("#accionHoy");
  if (!window.Datos || !TODAY.cargado) return;   // index.html trae el hueco reservado: nunca se ve una tarjeta que luego cambia
  const due = Datos.due().length, p = TODAY.pase, e = p ? estadoPase(p) : null, a = accionHoy(due), cerrado = a.k === "compra", listo = TODAY.prep?.estado === "listo";
  for (const k of Object.keys(HOY)) delete HOY[k];
  HOY.principal = a.go; HOY.actualizar = () => renderHome();
  el.setAttribute("aria-busy", "false");
  pintar(el, `${!cerrado && hechoHoy() ? `<span class="ok">✓ Ya practicaste hoy</span>` : ""}<h2>${esc(a.t)}</h2>${a.s ? `<p class="muted">${esc(a.s)}</p>` : ""}${a.en ? `<p class="en ah-q">${esc(a.en)}</p>` : ""}
    ${a.html || `<button class="primary wide" id="ahGo" data-a="principal">${esc(a.btn)}</button>`}${a.nota ? `<p class="muted small">${esc(a.nota)}</p>` : ""}`);
  pintar($("#hoyAviso"), TODAY.fallo ? `No pude actualizar esta pantalla: es lo último que guardamos. <button class="linklike" data-a="actualizar">Actualizar</button>` : "");
  $("#hoyAviso").hidden = !TODAY.fallo;
  // La carpeta siempre tiene su fila, salvo cuando ya es la acción de arriba
  $("#prepBtn").hidden = a.k === "prep" || (cerrado && !listo);
  $("#prepBtn small").textContent = listo ? `Tu carpeta${TODAY.prep.cargo ? ` · ${TODAY.prep.cargo}` : ""}` : "Con tu hoja de vida y la oferta";
  // Debajo, en blanco, lo demás que sirve hoy: tres filas como máximo
  const filas = [], s = sceneOfDay();
  const fila = (k, ic, t, sub, go) => { if (a.k !== k && filas.length < 3) { filas.push({ k, ic, t, sub }); HOY[k] = go; } };
  if (!cerrado) {
    if (!yaHablo()) fila("video", "play", "Mira cómo se usa · 2 min", "Cómo responder y leer tu corrección", () => $("#tutBtn").click());
    if (due) fila("review", "loop", `Repasa ${frases(due)} · ${minRepaso(due)} min`, "Tus errores, antes de que se olviden", () => Repaso.open());
    // Entre las dos mediciones tiene que pasar al menos una semana: con el pase por terminar, un punto de partida no sirve
    if (TODAY.med === "final") fila("medir", "trend", "Mide tu avance", "Compara con tu punto de partida", () => Estudio.medicion());
    else if (TODAY.med === "partida" && p && yaHablo() && diasHasta(p.vence) > 7) fila("medir", "target", "Mide tu punto de partida · 20 min", "En tu primera semana; al final comparas tu avance", () => Estudio.medicion());
    if (s && !e?.agotado && a.k !== "primera") fila("scene", "chat", `Conversa con ${s.name}`, s.title, () => startScene(sceneOfDay(), { ya: true }));
    if (TODAY.lesson) fila("lesson", "book", "Sigue tu lección", `${TODAY.lesson.titulo || "Lección"} · paso ${TODAY.lesson.progreso?.paso || 1} de 6`, () => Estudio.open(TODAY.lesson.id));
  }
  pintar($("#today"), filas.map((f) => `<button class="tile" data-a="${f.k}"><span class="ic" aria-hidden="true"><svg><use href="#i-${f.ic}"/></svg></span><span><b>${esc(f.t)}</b><small>${esc(f.sub)}</small></span></button>`).join(""));
  $("#allScenes").hidden = !!e?.fin;
  // El pase: una línea gris al final; sube bajo la acción solo cuando hay algo que decidir
  const hoy = $("#paseHoy"), decidir = !!(e?.alerta || e?.agotado);
  hoy.hidden = !e || cerrado || (!decidir && !yaHablo());
  hoy.classList.toggle("alerta", decidir);
  if (e) pintar(hoy, `<span>${esc(e.hoy)}${e.alerta && listo && p.segundos_total - p.segundos_usados >= SEG_CONVERSACION ? " Usa las que te quedan en un simulacro." : ""}</span>${decidir ? `<a href="${esc(COMPRA_URL)}" target="_blank" rel="noopener">Sumar 15 conversaciones y 30 días</a>${mismoCorreo()}` : ""}`);
  if (decidir !== (hoy.previousElementSibling === $("#hoyAviso"))) (decidir ? $("#hoyAviso") : $("#semana")).after(hoy);
  pintarAvisos(cerrado);
}
// Lo que no hace falta para empezar llega después de la primera práctica: nivel, objetivos, semana y racha
function pintarAvisos(cerrado) {
  const listo = !cerrado && yaHablo() && store.get("perfilSynced", false);
  const faltaNivel = listo && store.get("level", null) === null && !store.get("lastTest", null);   // solo a quien nunca eligió nivel ni hizo el test
  $("#levelNudge").hidden = !faltaNivel;
  $("#goalsNudge").hidden = !listo || faltaNivel || document.body.classList.contains("con-pase") || !!window.Estudio?.goalsSummary?.();
  $("#semana").hidden = cerrado || !TODAY.dias;
  const r = TODAY.racha, dias = `${r} ${r === 1 ? "día" : "días"}`;
  $("#semanaTxt").textContent = !TODAY.hoy ? (r ? `Con una respuesta hoy mantienes tu racha de ${dias}` : "Con una respuesta hoy empiezas tu racha")
    : `${TODAY.min >= META_MIN ? `✓ Meta de hoy cumplida: ${TODAY.min} min` : `${TODAY.min} de ${META_MIN} min hoy`}${r ? ` · racha de ${dias}` : ""}`;
}
/* Todo lo de Hoy se pide junto y se pinta una sola vez. Lo que falle o tarde más de 8 s usa lo último guardado en el
   teléfono (hoyEstado: pase, si ya habló y la siguiente pregunta); sin nada guardado, accionHoy() igual propone algo. */
const TOPE_HOY = 8000;
let cargandoHoy = null, otraVezHoy = 0, creandoDesde = 0;
function cargarHoy() {
  return cargandoHoy ||= (async () => {
    const pedir = (f) => conTope(Promise.resolve().then(f), TOPE_HOY, "hoy_tope");
    const [pase, datos, prep, med] = await Promise.allSettled([pedir(leerPase), pedir(refreshToday), pedir(() => window.Prep.siguiente()), pedir(() => window.Estudio.estadoMedicion()), pedir(() => window.Datos.sync())]);
    const ok = (r) => r.status === "fulfilled", v = store.get("hoyEstado", {});
    TODAY.fallo = ![pase, datos, prep].every(ok);
    TODAY.falloPase = !ok(pase);
    TODAY.pase = ok(pase) ? S.pase : TODAY.pase ?? v.pase;
    TODAY.prep = ok(prep) ? prep.value : TODAY.prep ?? (v.prep?.estado === "creando" ? null : v.prep) ?? null;   // «creando» guardado de otra visita ya no dice nada
    TODAY.hablo = ok(datos) ? datos.value : TODAY.hablo ?? v.hablo ?? null;
    TODAY.med = ok(med) ? med.value.toca : null;
    TODAY.cargado = true; TODAY.visto = Date.now();
    if (S.session) store.set("hoyEstado", { pase: TODAY.pase, prep: TODAY.prep, hablo: TODAY.hablo });
    cargandoHoy = null;
    renderToday();
    clearTimeout(otraVezHoy);
    creandoDesde = TODAY.prep?.estado === "creando" ? creandoDesde || Date.now() : 0;
    if (creandoDesde && Date.now() - creandoDesde < 300_000) otraVezHoy = setTimeout(() => { if (!$("#home").hidden && !document.hidden) cargarHoy(); }, 15_000);   // la tarjeta cambia sola cuando la carpeta queda lista
  })();
}
// Racha, minutos, semana y lección en curso (desde el servidor, por si practicó en otro equipo). Devuelve si alguna vez respondió
async function refreshToday() {
  const since = new Date(Date.now() - 400 * 864e5).toISOString();
  // Lo más reciente primero: si el servidor recorta filas, se pierde lo viejo y no la racha actual
  const [ses, rep, lec, ent] = await Promise.all([
    sb.from("sesiones").select("inicio,fin,turnos").gt("turnos", 0).gte("inicio", since).order("inicio", { ascending: false }),
    sb.from("repasos").select("repasado").gte("repasado", since).order("repasado", { ascending: false }),
    sb.from("lecciones").select("id,titulo,progreso,tokens").order("actualizado", { ascending: false }).limit(8),
    sb.from("expediente_intentos").select("creado").eq("tipo", "respuesta").gte("creado", since).order("creado", { ascending: false }).limit(800),
  ]);
  if (ses.error) throw ses.error;
  TODAY.lesson = (lec.data || []).find((l) => !["creando", "error"].includes(l.tokens?.estado) && (l.progreso?.paso || 1) < 6 && !l.progreso?.conversada) || null;
  const today = dayKey(), dia = (x) => dayKey(new Date(x)), conv = ses.data || [], repasos = (rep.data || []).map((r) => r.repasado), resp = (ent.data || []).map((r) => r.creado);
  const days = new Set([...conv.map((s) => s.inicio), ...repasos, ...resp].map(dia));
  if (store.get("practicaHoy", "") === today) days.add(today);
  TODAY.hoy = days.has(today); TODAY.dias = days.size;
  // Conversaciones medidas de inicio a fin (máximo 30 min cada una); repaso, 25 s por frase; cada respuesta de entrevista, 2 min
  const seg = conv.filter((s) => dia(s.inicio) === today).reduce((a, s) => a + Math.min(1800, Math.max(0, (Date.parse(s.fin || s.inicio) - Date.parse(s.inicio)) / 1000)), 0)
    + repasos.filter((x) => dia(x) === today).length * 25 + resp.filter((x) => dia(x) === today).length * 120;
  TODAY.min = Math.max(TODAY.hoy ? 1 : 0, Math.floor(seg / 60));
  const d = new Date();
  if (!days.has(today)) d.setDate(d.getDate() - 1);   // hoy aún no cuenta en contra
  TODAY.racha = 0;
  while (days.has(dayKey(d))) { TODAY.racha++; d.setDate(d.getDate() - 1); }
  renderWeek(days);
  return conv.length || resp.length ? true : ent.error ? null : false;   // sin poder comprobarlo no se asume que nunca habló
}
const META_MIN = 10;   // la meta del día, en minutos
/* Al terminar una práctica, una sola invitación a volver, una sola vez: el recordatorio si el equipo lo permite;
   en iPhone sin instalar, cómo ponerla en la pantalla de inicio. showRecap la llama; nunca en la prueba ni en la medición. */
function ofrecerHabito(el) {
  if (S.prueba || store.get("recOfrecido", false)) return;
  const instalada = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  if (window.Estudio?.puedeRecordar?.()) {
    const hora = Math.min(22, Math.max(6, new Date().getHours()));
    el.innerHTML = `<div class="notice habito" data-kind="info"><b>¿Te aviso cada día a ${hora === 13 ? "la" : "las"} ${hourLabel(hora)}?</b> Solo los días que no hayas practicado.
      <div class="habito-b"><button class="ghost" data-b="si">Sí, avísame</button><button class="linklike" data-b="no">Ahora no</button></div><p class="small" role="status"></p></div>`;
    const si = el.querySelector('[data-b="si"]');
    si.onclick = () => {
      si.disabled = true;
      Estudio.activarRecordatorio(hora).then((r) => {   // pide el permiso dentro del toque
        if (!r.ok) { si.disabled = false; el.querySelector('[role="status"]').textContent = r.motivo; return; }
        el.innerHTML = `<div class="notice" data-kind="info" role="status">✓ Listo: te avisamos a ${esc(r.cuando)}, solo los días que no hayas practicado. Cámbialo o apágalo en Tú → Recordatorio.</div>`;
      });
    };
  } else if (EN_IOS && !instalada && !("PushManager" in window)) {
    el.innerHTML = `<div class="notice habito" data-kind="info"><b>Ten la app a la mano.</b> Ponla en tu pantalla de inicio y podrás activar un aviso diario:
      <ol class="steps-list"><li>Toca <b>Compartir</b> en el navegador.</li><li>Elige <b>«Agregar a inicio»</b>.</li><li>Abre la app desde ese ícono. Si te pide entrar, usa tu correo y tu contraseña.</li></ol>
      <div class="habito-b"><button class="ghost" data-b="no">Entendido</button></div></div>`;
  } else return;
  store.set("recOfrecido", true);
  el.querySelector('[data-b="no"]').onclick = () => { el.innerHTML = ""; store.set("recSinTocar", 2); };   // dijo que no: el cuaderno tampoco vuelve a ofrecerlo
}
window.ofrecerHabito = ofrecerHabito;
function renderWeek(days) {
  const el = $("#week");
  const mon = new Date(); mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));
  const today = dayKey();
  let n = 0;
  const html = ["L", "M", "M", "J", "V", "S", "D"].map((l, i) => {
    const x = new Date(mon); x.setDate(mon.getDate() + i);
    const k = dayKey(x), ok = days.has(k); if (ok) n++;
    return `<div class="wd ${ok ? "on" : ""} ${k === today ? "now" : ""}"><span>${l}</span><i>${ok ? "✓" : ""}</i></div>`;
  }).join("");
  el.innerHTML = html;
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", `Esta semana practicaste ${n} de 7 ${n === 1 ? "día" : "días"}`);
}
function renderReminder() {
  const r = store.get("recordatorio", {});
  $("#reminderNow").textContent = r.activo ? `Cada día, ${hourLabel(r.hora)}` : "Un aviso cada día";
}
const hourLabel = (h) => `${((Number(h) + 11) % 12) + 1}:00 ${Number(h) < 12 ? "a. m." : "p. m."}`;
function renderVoicePicker() {
  const sel = $("#voiceSel"); if (!S.scene) return;
  const opts = S.availableVoices || window.VOICE_CANDIDATES;
  const cur = voiceFor(S.scene);
  sel.innerHTML = opts.map((v) => `<option value="${v}" ${v === cur ? "selected" : ""}>${v.replace("en-US-", "").replace("MultilingualNeural", "").replace(/Neural$/, " (clásica)")}</option>`).join("");
}

function wire() {
  $("#allScenes").onclick = () => document.querySelector('.tabbar [data-tab="conversar"]').click();
  for (const b of document.querySelectorAll(".tabbar button")) b.onclick = () => {
    for (const x of document.querySelectorAll(".tabbar button")) { if (x === b) x.setAttribute("aria-current", "page"); else x.removeAttribute("aria-current"); }
    for (const t of document.querySelectorAll(".tabpanel")) t.hidden = t.dataset.tab !== b.dataset.tab;
    $("#homeBody").scrollTop = 0;
    cerrarDeslizadas();
    armarAtras();
  };
  let envios = 0;
  $("#forgotBtn").onclick = async () => {
    const email = $("#email").value.trim().toLowerCase(), err = $("#loginErr"), ok = $("#forgotMsg");
    err.textContent = ""; ok.hidden = true;
    if (!email) { err.textContent = "Escribe arriba tu correo y vuelve a tocar «Olvidé mi contraseña o nunca la creé»."; $("#email").focus(); return; }
    const btn = $("#forgotBtn"), rotulo = btn.textContent, envio = ++envios;
    btn.disabled = true; btn.textContent = "Enviando…";
    let error = null;
    try { ({ error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname })); } catch (e) { error = e; }
    if (error) {
      btn.disabled = false; btn.textContent = rotulo;
      err.textContent = error.status === 429 ? "Ya pediste varios correos. Espera unos minutos y usa el último que te llegó." : "No pude enviar el correo. Revisa tu internet e intenta de nuevo.";
      return;
    }
    // No se dice si la cuenta existe
    ok.textContent = `Si ${email} tiene cuenta, en unos minutos te llega un enlace para crear tu contraseña. Mira también en no deseado y promociones. Usa el más reciente: sirve una sola vez.`;
    ok.hidden = false; ok.scrollIntoView({ block: "nearest" });
    const hasta = Date.now() + 60_000;
    const cuenta = () => {
      if (envio !== envios) return;
      const s = Math.ceil((hasta - Date.now()) / 1000), espera = s > 0 && $("#email").value.trim().toLowerCase() === email;   // con otro correo (lo corrigió) no espera
      btn.disabled = espera; btn.textContent = espera ? `Enviar otro en ${s} s` : rotulo;
      if (s > 0) setTimeout(cuenta, 1000);
    };
    cuenta();
  };
  $("#loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("#loginGo"), err = $("#loginErr");
    if (btn.disabled) return;
    btn.disabled = true; btn.textContent = "Entrando…";
    err.textContent = ""; $("#forgotMsg").hidden = true;
    const email = $("#email").value.trim().toLowerCase(), clave = $("#password").value;   // el correo nunca distingue mayúsculas
    let error = null;
    try { ({ error } = await sb.auth.signInWithPassword({ email, password: clave })); } catch (x) { error = x; }
    btn.disabled = false; btn.textContent = "Entrar";
    if (!error && clave === email.split("@")[0]) { store.set("forzarClave", true); setTimeout(() => window.Estudio?.password(true), 80); }   // entró con la clave inicial: debe cambiarla
    if (!error && S.pruebaEsperando) { location.replace(location.pathname); return; }   // la página arrancó como prueba: sin recargar, la app no está conectada a la cuenta
    if (error) err.textContent = error.status === 429 ? "Demasiados intentos. Espera unos minutos o toca «Olvidé mi contraseña o nunca la creé»."
      : error.status >= 400 && error.status < 500 ? "No pude entrar: revisa el correo y la contraseña. Si compraste tu pase, entra con el correo que usaste para pagar en Hotmart." : "No pude conectar. Revisa tu internet e intenta de nuevo.";
  });
  $("#orb").onclick = () => {
    if (S.sinPase && S.scene) { avisoPase(S.sinPase); return; }
    if (S.state === "idle") begin();
    else if (S.state === "hearing" || (S.state === "listening" && turno.partes.length)) cerrarTurno();   // «ya terminé»
    else if (S.state === "listening" && !vadNode) enableMic();
    else if (S.state === "paused") resumeSession();
    else if (S.state === "speaking") { stopSpeaking(); setState("listening", ""); }
  };
  $("#pauseBtn").onclick = () => (S.state === "paused" ? resumeSession() : pauseSession(""));
  $("#backBtn").onclick = () => {
    // Prueba a medias: sin respuestas no hay resumen y con 1 o 2 no hay evaluación. Se avisa antes de cerrar
    if (S.prueba && S.scene && !S.pruebaFin) {
      const abierta = !!$("#pruebaSalida");
      pauseSession("");
      if (!S.history.length) apagarMic();
      const listas = (S.sesion?.turnos || 0) - (S.turnoFallido ? 1 : 0), medias = turno.partes.length > 0 || !!S.turnoFallido;
      if (!listas && (abierta || S.pruebaAgotada)) { location.href = "/entrevista/"; return; }
      const hechas = listas + (turno.partes.length ? 1 : 0);
      if (!listas || (hechas < MIN_EVAL && !S.salidaVista && !S.pruebaAgotada)) { if (listas) S.salidaVista = true; pruebaSalida(listas, hechas, medias); return; }
    }
    pauseSession("");   // también rescata lo que ibas diciendo
    turno.id++; turno.cerrando = false;   // lo que Azure aún esté por entregar ya se rescató
    if (S.turnoFallido && S.history.at(-1)?.role === "user") {   // sin respuesta del personaje no cuenta como respondida: si tocas «Seguir», te espera en la caja
      const dicho = S.history.pop().content;
      quitarParcial(); [...document.querySelectorAll("#log .msg.me")].at(-1)?.remove();
      if (!turno.partes.length) $("#typeBox").value ||= dicho;
      if (S.sesion) S.sesion.turnos--;
      if (!S.prueba && !S.sesion?.turnos && !turno.partes.length) S.fraseSuelta = { id: S.scene.id, t: dicho };   // sin resumen ni «Seguir»: te espera al volver a esta escena
    }
    quitarFallo();
    if (turno.partes.length && S.sesion) {   // terminaste sin tocar Listo: esa respuesta también cuenta
      const dicho = turno.partes.join(" "); turno.partes = [];
      S.history.push({ role: "user", content: dicho }); addBubble("user", dicho);
      S.sesion.turnos++; S.sesion.palabras_jose += countWords(dicho);
      saveSessionNow();   // pauseSession() guardó antes de sumarla
    }
    apagarMic(); const scene = S.scene, ses = S.sesion, list = S.corrections || [], from = scene?.returnTo, hist = S.history || []; S.scene = null; S.sesion = null; S.retry = null;
    const leave = () => { if (S.prueba) return; if (from && window.Estudio) Estudio.reopen(from, ses?.turnos > 0); else { renderHome(); show("home"); } };
    if (scene && ses?.turnos > 0) showRecap(scene, ses, list, leave, hist); else leave();
  };
  $("#endBtn").onclick = () => $("#backBtn").click();   // termina la práctica y lleva al resumen
  $("#listoBtn").onclick = cerrarTurno;
  document.addEventListener("keydown", (e) => {          // en computador, la barra espaciadora es Listo
    if (e.code !== "Space" || e.repeat || $("#talk").hidden || $("#listoBtn").hidden) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    e.preventDefault();
    cerrarTurno();
  });
  $("#manualChk").onchange = (e) => {
    store.set(S.scene?.prep ? "manualSim" : "manualConv", e.target.checked);
    if (!e.target.checked && turno.partes.length) cerrarTurno();   // si vuelves a automático no se pierde lo que ya dijiste
  };
  $("#reviewBtn").onclick = () => { if (window.Repaso) Repaso.open(); };
  $("#typeForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const t = $("#typeBox").value.trim(); if (!t) return;
    if (!S.history.length && S.state !== "idle" && !preparing) return;
    // Prueba: el pase aún no llega. El texto se queda en la caja y se envía solo cuando llegue
    if (S.prueba && !S.pruebaToken) {
      notice("Un momento: preparando tu entrevista…", "info");
      if (S.envioPend) return;
      S.envioPend = true;
      paseListo().then((ok) => {
        S.envioPend = false;
        if (!S.prueba) return;
        if ($("#pruebaSalida")) { notice(""); return; }   // tocó «Salir» mientras tanto: el texto la espera en la caja si toca «Seguir»
        if (ok) { notice(""); $("#typeForm").requestSubmit(); } else sinConexionPrueba();
      });
      return;
    }
    const freno = !S.history.length && frenoPase(S.scene);
    if (freno) { avisoPase(freno); return; }
    $("#typeBox").value = "";
    if (S.retry && handleRetry(t)) return;
    unlockAudio();                        // tras volver de segundo plano el audio puede estar suspendido
    if (!S.history.length) openScene();   // también si el micrófono aún se abre: begin() verá que ya empezaste
    if (vadNode) { try { vadNode.start(); } catch {} keepAwake(); }   // escribir también reanuda el micrófono: «Escuchando» debe ser cierto
    if (!AZ.synth) azureToken().then(() => { if (!AZ.synth) makeSynth(); }).catch(() => {});
    userSaid(t);
  });
  for (const b of document.querySelectorAll("[data-nivel]")) b.onclick = () => { setLevel(b.dataset.nivel); paintNivel(); paintPrefs(); };
  $("#rateSel").onchange = (e) => { S.rate = Number(e.target.value); store.set("rate", S.rate); paintPrefs(); };
  $("#rateSel2").onchange = (e) => { S.rate = Number(e.target.value); store.set("rate", S.rate); $("#rateSel").value = e.target.value; paintPrefs(); };
  $("#bargeChk").onchange = (e) => { S.bargeIn = e.target.checked; store.set("bargeIn", S.bargeIn); paintPrefs(); };
  $("#corrChk").onchange = (e) => { S.voiceCorr = e.target.checked; store.set("voiceCorr", S.voiceCorr); $("#corrChk2").checked = S.voiceCorr; paintPrefs(); };
  $("#corrChk2").onchange = (e) => { S.voiceCorr = e.target.checked; store.set("voiceCorr", S.voiceCorr); $("#corrChk").checked = S.voiceCorr; if (!S.voiceCorr) coachQ.length = 0; paintPrefs(); };
  $("#voiceSel").onchange = (e) => { S.voices[S.scene.id] = e.target.value; store.set("voices", S.voices); };
  $("#voiceTry").onclick = async () => {
    const btn = $("#voiceTry"), scene = S.scene;
    const text = "Hi, this is how I sound. Does this voice work for you?";
    unlockAudio();                        // iOS: debe ocurrir dentro del toque
    if (["thinking", "hearing", "speaking"].includes(S.state)) { notice("Espera a que termine este turno para probar la voz."); return; }
    stopSpeaking();                       // un audio anterior colgado no debe dejar la muestra en cola para siempre
    notice("");
    const done = () => { btn.disabled = false; btn.textContent = "Probar"; };
    btn.disabled = true; btn.textContent = "Cargando…";
    try { await azureToken(); if (!AZ.synth) makeSynth(); }
    catch { done(); notice("No se pudo probar la voz. Revisa tu conexión e intenta de nuevo."); return; }
    if (S.scene !== scene) { done(); return; }
    try { vadNode?.pause(); } catch {}    // el micrófono no debe tomar la muestra como si hubieras hablado tú
    player.onIdle = () => maybeCoach();
    speakItem({ text, gen: S.gen, ssml: ssml(text, voiceFor(scene)), preview: true,
      onStart: () => { btn.textContent = "Sonando…"; },
      onEnd: () => { done(); if (S.state === "listening") { try { vadNode?.start(); } catch {} } },
    });
  };
  $("#settingsBtn").onclick = () => { renderVoicePicker(); $("#rateSel2").value = String(S.rate); $("#corrChk2").checked = S.voiceCorr; $("#manualChk").checked = modoManual(); $("#settings").hidden = !$("#settings").hidden; };
  let taps = 0, tt = null;
  $("#sceneName").onclick = () => { taps++; clearTimeout(tt); tt = setTimeout(() => (taps = 0), 1200); if (taps >= 5) { taps = 0; $("#debug").hidden = !$("#debug").hidden; renderDebug(); } };
  if (location.hash === "#debug") $("#debug").hidden = false;
  $("#signOut").onclick = confirmarSalida;
  $("#goalsBtn").onclick = () => window.Estudio?.goals();
  for (const id of ["#accionHoy", "#today", "#hoyAviso"]) $(id).onclick = (e) => { const b = e.target.closest("[data-a]"); if (b) HOY[b.dataset.a]?.(); };
  $("#goalsNudgeBtn").onclick = () => window.Estudio?.goals();
  for (const b of document.querySelectorAll("#levelNudge [data-lv]")) b.onclick = () => { setLevel(b.dataset.lv); renderHome(); };
  $("#levelTest").onclick = () => window.Estudio?.test();
  ojoClave($("#loginForm"));
}

// Cerrar sesión pregunta primero: muchas personas crearon su contraseña una sola vez y no la recuerdan
function confirmarSalida() {
  const btn = $("#signOut"), caja = document.createElement("div");
  caja.className = "srow editing";
  caja.innerHTML = `<p class="small" style="margin:0">¿Cerrar sesión en este teléfono? Para volver a entrar necesitas <b>${esc(S.session?.user?.email || "tu correo")}</b> y tu contraseña.</p>
    <div class="lname-btns"><button class="ldanger" data-b="si">Cerrar sesión</button><button class="ghost" data-b="no">Cancelar</button></div>
    <p class="small lname-err" role="alert"></p>`;
  btn.hidden = true; btn.after(caja); caja.scrollIntoView({ block: "nearest" });
  const si = caja.querySelector('[data-b="si"]'), no = caja.querySelector('[data-b="no"]');
  no.onclick = () => { caja.remove(); btn.hidden = false; btn.focus(); };
  no.focus({ preventScroll: true });
  let forzar = false;
  si.onclick = async () => {
    si.disabled = no.disabled = true; si.textContent = "Cerrando…";
    const motivo = await cerrarSesion({ forzar });
    if (!motivo) return;
    caja.querySelector(".lname-err").textContent = motivo;
    forzar = navigator.onLine !== false && sinSubir() > 0;   // en el segundo toque ya sabe que se pierden
    si.disabled = no.disabled = false; si.textContent = forzar ? "Salir y perderlos" : "Cerrar sesión";
    caja.scrollIntoView({ block: "nearest" });
  };
}
// Lo que solo está en este teléfono: el cuaderno y las historias «con cambios por guardar»
const sinSubir = () => (window.Datos?.pendingWrites?.() || 0) + (window.Prep?.sinSubir?.() || 0);
// Cierra la sesión y recarga. Si no pudo, devuelve el motivo en palabras. forzar: salir aunque queden cambios sin subir
async function cerrarSesion({ forzar = false } = {}) {
  if (navigator.onLine === false) return "Necesitas conexión para cerrar la sesión.";
  try { await conTope(Promise.resolve(window.Datos?.sync()), 8000, "sync_tope"); } catch {}   // sube lo pendiente antes de cerrar la sesión
  const pend = sinSubir();
  if (pend && !forzar) return `Hay ${pend} ${pend === 1 ? "cambio" : "cambios"} sin subir: si sales ahora, ${pend === 1 ? "se pierde" : "se pierden"}.`;
  // Este teléfono deja de recibir los avisos de esta cuenta (va antes de cerrar la sesión: la tabla exige estar autenticado)
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    const sub = await reg?.pushManager?.getSubscription();
    if (sub) { await sb.from("push_subs").delete().eq("endpoint", sub.endpoint); await sub.unsubscribe(); }
  } catch (e) { console.warn("push al salir", e); }
  saliendo = true;
  try { const { error } = await sb.auth.signOut(); if (error) throw error; }
  catch { saliendo = false; return "No pude cerrar la sesión. Revisa tu conexión e intenta de nuevo."; }
  limpiarLocal(false);   // lo personal de este usuario no debe verlo quien entre después en el mismo teléfono
  location.reload();   // limpia también lo que está en memoria (cuaderno, cola)
  return "";
}

// Todo lo personal que la app guarda en el teléfono. Se borra al tocar «Salir» y también cuando entra otra cuenta
// (la sesión pudo terminar sin «Salir»: contraseña cambiada en otro equipo, token vencido).
const LOCALES = ["objetivos", "myScenes", "perfilSynced", "customScenes", "lastTest", "lessonIndex", "tarjetas", "cola", "sincronizado", "recordatorio", "practicaHoy", "retos", "level", "voices", "metrics", "escenasSinSubir", "forzarClave", "escenasOcultas", "simPendiente", "prepBorrador", "pistaDeslizar", "tradLineas", "pistaTraducir", "nivelSinSubir", "testEnCurso", "recSinTocar", "recOfrecido", "hoyEstado", "conPase", "niveles5",
  "pd-tut", "pd-medir", "pd-prep", "dueno"];   // pd-*: los pasos del primer día ya no existen, pero quedaron en teléfonos
// El enlace de invitación abierto en esta carga sigue pidiendo crear la contraseña aunque se borre lo de la cuenta anterior
let enlaceClave = false;
function limpiarLocal(conservarEnlace = true) {
  try { window.Prep?.cerrar(); } catch {}   // un formulario abierto volvería a guardarse al recargar
  try {
    for (const k of LOCALES) localStorage.removeItem("sala:" + k);
    for (const k of Object.keys(localStorage)) if (k.startsWith("sala:lesson:") || k.startsWith("nuevasHoy:")) localStorage.removeItem(k);
  } catch {}
  if (conservarEnlace && enlaceClave) store.set("forzarClave", "nueva");
}
window.limpiarLocal = limpiarLocal;   // Datos.sync lo usa si descubre que entró otra cuenta (enlace de correo)
function duenoLocal() { try { return JSON.parse(localStorage.getItem("sala:dueno") || "null"); } catch { return null; } }

async function boot() {
  // Con señal lenta la copia sin conexión puede entregar la página de otra versión: se recarga hasta 4 veces,
  // porque la versión nueva puede tardar varios segundos en quedar instalada
  if (!$("#accionHoy")) {
    let n = 4; try { n = Number(sessionStorage.getItem("sala:mezcla")) || 0; sessionStorage.setItem("sala:mezcla", n + 1); } catch { n = 4; }
    if (n < 4) { setTimeout(() => location.reload(), 2000 + n * 2000); return; }
  }
  wire();
  fitViewport();
  window.visualViewport?.addEventListener("resize", fitViewport);
  window.visualViewport?.addEventListener("scroll", fitViewport);
  // En la prueba no: bajaría toda la app otra vez justo cuando la persona abre el micrófono
  if (!PRUEBA_URL && "serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  precargarVad();
  if (!configured()) { show("setup"); return; }
  if (!SDK || !window.supabase) { show("setup"); $("#setupTitle").textContent = "No se pudo abrir"; $("#setupMsg").textContent = "La app no terminó de cargar. Revisa tu conexión y vuelve a intentar.";
    $("#setupMsg").insertAdjacentHTML("afterend", `<button class="primary wide" type="button">Volver a intentar</button>`); $("#setup button").onclick = () => location.reload(); return; }
  // Enlace del correo de bienvenida o de recuperación: se lee antes de que la librería limpie la dirección
  const enlace = location.hash;
  // Solo un enlace real (con su token) pide crear contraseña sin la actual; escribir «#type=recovery» a mano no basta
  if (/type=(invite|recovery)/.test(enlace) && /access_token=[\w.-]{20,}/.test(enlace)) { enlaceClave = true; store.set("forzarClave", "nueva"); }
  if (/error_code=/.test(enlace)) { history.replaceState(null, "", location.pathname); setTimeout(() => { const e = $("#loginErr"); if (e) e.textContent = "Ese enlace ya no sirve. Escribe tu correo y toca «Olvidé mi contraseña o nunca la creé» para recibir otro."; }, 300); }
  sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true } });
  window.Fallos?.conectar(sb);
  const { data } = await sb.auth.getSession();
  S.session = data.session;
  // ?prueba: conversación de prueba sin cuenta. Quien ya tiene cuenta entra normal.
  if (PRUEBA_URL && !S.session) { iniciarPrueba(); return; }
  if (PRUEBA_URL) history.replaceState(null, "", location.pathname);
  if (window.Datos) { Datos.init(sb); Datos.onChange(() => { if (!$("#home").hidden) renderReviewCount(); }); }
  sb.auth.onAuthStateChange((_ev, session) => {
    const fromLogin = !$("#login").hidden || !$("#splash").hidden;
    S.session = session;
    if (!session) {
      if (S.scene) { pauseSession(""); S.scene = null; S.sesion = null; S.retry = null; }   // sesión vencida en plena escena: al volver a entrar se va a Inicio
      // La sesión terminó sin «Salir»: la hoja de vida y el simulacro pendiente no se quedan a la vista de otra cuenta
      try { window.Prep?.cerrar(); } catch {}   // el formulario abierto deja de escuchar: al ocultarse la página volvía a guardar la hoja de vida
      try { localStorage.removeItem("sala:prepBorrador"); localStorage.removeItem("sala:simPendiente"); localStorage.removeItem("sala:hoyEstado"); } catch {}
      show("login");
      return;
    }
    // Entra otra cuenta en este teléfono: nada de la anterior (nivel, escenas, cuaderno) pasa a la nueva
    const dueno = duenoLocal();
    if (_ev === "SIGNED_IN" && dueno && dueno !== session.user.id) { saliendo = true; limpiarLocal(); location.reload(); return; }
    // Solo una entrada real lleva a Inicio: volver a la app o renovar el token no te saca de donde estás
    if (fromLogin) { renderHome(); show("home"); }
    if (_ev === "SIGNED_IN" && !S.scene) { window.Estudio?.syncPerfil?.(); window.Datos?.sync(); }
  });
  if (S.session) { renderHome(); show("home"); window.Estudio?.syncPerfil?.(); if (store.get("forzarClave")) { const pedir = () => window.Estudio?.password(store.get("forzarClave") === "nueva" ? "nueva" : true); document.readyState === "complete" ? pedir() : addEventListener("load", pedir, { once: true }); } } else show("login");
  // ?leccion=id viene de tocar una notificación con la app cerrada
  const lid = new URLSearchParams(location.search).get("leccion");
  if (lid) { history.replaceState(null, "", location.pathname); if (S.session && window.Estudio) Estudio.open(lid); }
}
/* ---------------- conversación de prueba sin cuenta ---------------- */
// Entra desde la landing o desde el login con ?prueba. El servidor entrega un pase firmado (función espera)
// que solo abre la conversación, la corrección, la voz y la evaluación final, con topes en la base (PRUEBA_TOPES).
// No se crea cuenta y en el teléfono no se guarda nada: ni cuaderno ni sesiones. El pase vive en esta pestaña.
async function iniciarPrueba() {
  S.prueba = true;
  document.body.classList.add("prueba");
  if (window.Datos) { Datos.saveSession = () => {}; Datos.addFromCorrection = () => {}; }
  let tok = null;
  try { tok = sessionStorage.getItem("sala:prueba"); } catch {}
  if (tok) S.pruebaToken = tok;
  // La entrevista se ve YA y el pase llega por detrás. Medido 16-nov: en frío la función tarda ~6,5 s y antes
  // la persona solo veía el logo: 27 de 27 inicios desde el celular se fueron sin responder.
  S.pruebaEsperando = tok ? Promise.resolve(true) : pedirPasePrueba();
  pruebaEscena();
  if (conDatos()) setTimeout(precargarModelo, 1500);   // la mitad se va en 3 s: no se les gastan datos
  trackPrueba(EN_APP ? "vista_app" : "vista");
  medirSalidaPrueba();
}
// 16-nov: cuánto tiempo se queda la persona antes de irse (la primera vez que deja la página), en tramos.
// Distingue «tocó por curiosidad y se fue en segundos» (problema del anuncio) de «leyó y se fue» (problema de la tarjeta).
function medirSalidaPrueba() {
  const t0 = performance.now();
  let enviado = false;
  const salir = () => {
    if (enviado) return;
    enviado = true;
    const s = (performance.now() - t0) / 1000;
    const tramo = s < 3 ? "0-3s" : s < 10 ? "3-10s" : s < 30 ? "10-30s" : s < 60 ? "30-60s" : s < 180 ? "1-3m" : "3m+";
    trackPrueba("salida_" + tramo);
    const d = performance.now() / 1000;   // desde que abrió la página, con la carga incluida
    trackPrueba("sal2_" + (d < 3 ? "0-3s" : d < 10 ? "3-10s" : d < 30 ? "10-30s" : d < 60 ? "30-60s" : d < 180 ? "1-3m" : "3m+"));
  };
  addEventListener("pagehide", salir);
  document.addEventListener("visibilitychange", () => { if (document.hidden) salir(); });
}
// Navegador interno de Instagram o Facebook: ahí el micrófono suele estar bloqueado
const EN_APP = /Instagram|FBAN|FBAV|FB_IAB/i.test(navigator.userAgent);
const EN_ANDROID = /Android/i.test(navigator.userAgent);
async function pedirPasePrueba() {
  S.paseFallo = false;
  let j = {}, st = 0;
  // Un corte breve se reintenta solo (2 veces). Un pedido colgado no: pudo crear el pase, y hay un tope por conexión
  for (let intento = 0; ; intento++) {
    let colgado = false;
    j = {}; st = 0;
    try {
      const r = await fetch(`${CFG.SUPABASE_URL}/functions/v1/espera`, { method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout?.(20000),
        body: JSON.stringify({ evento: "prueba", donde: "inicio", sid: sidEmbudo(), interno: INTERNO, utm: Object.fromEntries(new URLSearchParams(location.search)) }) });
      st = r.status; j = await r.json().catch(() => ({}));
    } catch (e) { colgado = ["TimeoutError", "AbortError"].includes(e?.name); }
    if (j.token || colgado || intento === 2 || (st && st < 500)) break;
    await new Promise((r) => setTimeout(r, intento ? 3000 : 1000));
  }
  const tok = j.token || null;
  if (!tok) {
    logDebug("prueba sin pase " + st + " " + (j.error || ""));
    // Sin conexión la pregunta sigue en pantalla; se avisa cuando la persona toque o envíe (sinConexionPrueba)
    if (j.error !== "prueba_agotada") { S.paseFallo = true; window.Fallos?.registrar("funcion", "espera-prueba", st || "red"); return false; }
    history.replaceState(null, "", location.pathname);
    try { pauseSession(""); apagarMic(); } catch {}
    S.scene = null; S.prueba = false; document.body.classList.remove("prueba", "pre");
    show("login");
    $("#pruebaAgotada")?.remove(); $("#loginForm").insertAdjacentHTML("afterbegin", `<div id="pruebaAgotada">${pruebaAgotadaHTML(j.global)}</div>`); $("#loginErr").textContent = "";
    return false;
  }
  try { sessionStorage.setItem("sala:prueba", tok); } catch {}
  S.pruebaToken = tok;
  return true;
}
// Si el pase no llegó, el toque de la persona lo vuelve a pedir
function paseListo() { if (S.paseFallo) S.pruebaEsperando = pedirPasePrueba(); return S.pruebaEsperando; }
function sinConexionPrueba() {
  notice("No pudimos conectar. Toca para intentar de nuevo." + ($("#typeBox").value.trim() ? " Tu texto sigue aquí." : ""));
  if (!S.history.length) setState("idle", "Toca para intentar de nuevo");
}
// Abrir en Chrome desde el navegador de Instagram en Android; en iPhone no hay forma: se explica el menú ···
function enlaceNavegador() {
  if (!EN_ANDROID) return "";
  const u = location.host + location.pathname + location.search;
  return `<a class="linklike" href="intent://${esc(u)}#Intent;scheme=https;package=com.android.chrome;end">Abrir en Chrome</a>`;
}
const AVISO_APP = "Estás en el navegador de Instagram: si el micrófono no responde, escribe tu respuesta o toca ··· arriba y elige «Abrir en el navegador».";
function pruebaEscena() {
  S.pruebaFin = false; S.pruebaCerrando = false;
  // 16-nov: la prueba abre con la misma pregunta del súper comercial (message match): quien viene del reel prueba
  // exactamente lo que vio. Antes abría con «¿Es buen momento para hablar?» y 51 de 51 se fueron sin responder.
  const base = { ...(window.SCENES.find((s) => s.id === PRUEBA_ESCENA) || window.SCENES[0]), open: PRUEBA_OPEN,
    desc: "Cuenta una mejora que hiciste: el problema, lo que hiciste tú y el resultado." };
  startScene({ ...base, nivel: PRUEBA_NIVEL });
  $("#typeBox").placeholder = "Escribe tu respuesta en inglés";
  $("#sceneName").textContent = `Respuesta 1 de ${PRUEBA_TURNOS}`;
  $("#sceneWho").textContent = "Sarah · Reclutadora";
  // Solo la pregunta y dos caminos: hablar o escribir. El micrófono y la caja aparecen al elegir (clase «pre», en setState)
  $("#log").innerHTML = `<div class="prueba-pregunta" id="pruebaPregunta">
    <span class="lbl">${DE_VIDEO ? "La pregunta del video" : "Entrevista de práctica"} · Sarah, reclutadora</span>
    <p lang="en"><b>Tell me about a time you improved a process at work.</b></p>
    <span>${PRUEBA_ES}</span>
    <span class="muted small">Una frase corta basta. Te corrijo en español.</span>
    ${EN_APP ? `<span class="muted small prueba-app">${AVISO_APP}</span>${enlaceNavegador()}` : ""}
    <button class="primary wide" id="ppVoz">Responder con mi voz</button>
    <span class="muted small pp-nota">Te pediremos permiso para el micrófono: es solo para oír tu respuesta.</span>
    <button class="ghost wide" id="ppTexto">Escribir mi respuesta</button>
    <span class="muted small pp-nota prueba-linea">${PRUEBA_TURNOS} respuestas y tu evaluación · gratis · sin registrarte · tu voz no se guarda</span>
  </div>`;
  $("#ppVoz").onclick = begin;
  $("#ppTexto").onclick = () => {
    trackPrueba("texto");
    document.body.classList.remove("pre");   // antes de enfocar, en el mismo toque: así iPhone abre el teclado
    $("#typeBox").placeholder = "Una frase corta en inglés";
    $("#typeBox").focus();
  };
  avisoCookiesPrueba(false);   // al abrir solo carga el píxel si ya aceptó; el aviso sale tras la primera respuesta (metaEvento)
}
/* ---------------- píxel de Meta en la prueba (19-nov) ----------------
   Los anuncios llevan directo a la prueba, que no tenía píxel: Meta no sabía quién la empezaba y solo podía optimizar por visitas.
   Igual que en la landing: sin permiso no carga nada. La decisión es la misma (localStorage «sala:cookies», mismo dominio).
   Los eventos de antes de decidir esperan en cola y se envían solo si la persona acepta. */
const META_PIXEL = "1344665327666367";   // dataset «Sala de Ensayo» (no es secreto)
const META_COLA = [];
const META_EVENTO = { toque: "StartTrial", texto: "StartTrial", respuesta1: "SubmitApplication", reservar: "InitiateCheckout" };
function decisionCookies() { try { return localStorage.getItem("sala:cookies"); } catch { return null; } }
function cargarPixel() {
  if (window.fbq) return;
  const n = window.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); };
  n.push = n; n.loaded = true; n.version = "2.0"; n.queue = [];
  const t = document.createElement("script"); t.async = true; t.src = "https://connect.facebook.net/en_US/fbevents.js"; document.head.appendChild(t);
  window.fbq("init", META_PIXEL); window.fbq("track", "PageView");
  while (META_COLA.length) { const [nombre, datos] = META_COLA.shift(); window.fbq("track", nombre, datos); }
}
function metaEvento(donde) {
  const nombre = META_EVENTO[donde];
  if (!nombre) return;
  S.metaEnviados = S.metaEnviados || {};
  if (S.metaEnviados[nombre]) return;   // uno por prueba: «toque» y «texto» son el mismo inicio
  S.metaEnviados[nombre] = true;
  const datos = nombre === "InitiateCheckout" ? { value: enBF() ? 15 : 27, currency: "USD" } : { content_name: "prueba" };
  const d = decisionCookies();
  if (d === "si") { cargarPixel(); window.fbq("track", nombre, datos); }
  else if (!d) { META_COLA.push([nombre, datos]); if (donde === "respuesta1") S.cookiesPend = true; }
}
// Nunca junto al permiso del micrófono ni al teclado: sale cuando Sarah terminó de contestar la primera respuesta (setState)
function avisoCookiesPrueba(mostrar = true) {
  if (location.hostname !== "sala.lead10x.com.co" || INTERNO) return;
  const d = decisionCookies();
  if (d === "si") { cargarPixel(); return; }
  if (!mostrar || d || $("#ckPrueba")) return;
  // Fuera del scroll del chat, debajo de la barra: dentro del log quedaba tapado por el panel del micrófono en iPhone (20-nov)
  ($("#talk .talkbar") || $("#pruebaPregunta"))?.insertAdjacentHTML("afterend", `<div class="ck-prueba" id="ckPrueba" role="region" aria-label="Cookies">
    <span>¿Aceptas cookies de Meta? <a href="/entrevista/privacidad.html" target="_blank" rel="noopener">Info</a></span>
    <span class="ck-bot"><button type="button" class="ghost" id="ckNo">Solo necesarias</button><button type="button" class="ghost" id="ckSi">Aceptar</button></span></div>`);
  const decidir = (v) => { try { localStorage.setItem("sala:cookies", v); } catch {} $("#ckPrueba")?.remove(); if (v === "si") cargarPixel(); else META_COLA.length = 0; };
  $("#ckSi").onclick = () => decidir("si");
  $("#ckNo").onclick = () => decidir("no");
}
// listas: respuestas ya contestadas; hechas: suma la que quedó a medias
function pruebaSalida(listas, hechas, medias) {
  $("#pruebaSalida")?.remove();
  const n = MIN_EVAL - hechas, abierta = S.history.length > 0;
  $("#log").insertAdjacentHTML(abierta ? "beforeend" : "afterbegin", `<div class="prueba-aviso prueba-salida" id="pruebaSalida" role="dialog" aria-labelledby="psT">
    <b id="psT">${listas ? `${n === 1 ? "Te falta 1 respuesta" : `Te faltan ${n} respuestas`} para ver tu evaluación` : medias ? "Tu respuesta quedó a medias" : "Aún no respondiste ninguna pregunta"}</b>
    <span>${listas || medias ? "Sigues donde ibas. Una frase corta basta." : `Son ${PRUEBA_TURNOS} respuestas y al final ves tu evaluación. ¿Quieres seguir?`}</span>
    <button class="primary wide" id="psSeguir">Seguir</button>
    ${listas ? `<button class="linklike" type="button" id="psFin">Terminar así</button>` : `<a class="linklike" href="/entrevista/">Ver qué incluye Sala de Ensayo</a>`}
  </div>`);
  if (abierta) scrollLog(); else $("#logWrap").scrollTop = 0;
  $("#psSeguir").onclick = resumeSession;
  const fin = $("#psFin"); if (fin) fin.onclick = () => $("#backBtn").click();
  $("#psSeguir").focus({ preventScroll: true });
}
// «Prueba agotada»: quien vuelve a probar es el más interesado; se le da el camino de compra ahí mismo
function pruebaAgotadaHTML(global) {
  return `<div class="prueba-aviso prueba-agotada" role="status">
    <b>${global ? "La prueba gratis llegó a su cupo de hoy" : "Ya usaste la prueba gratis de hoy"}</b>
    <span>Puedes volver mañana o empezar ahora con tu acceso: 30 días para ensayar con tu hoja de vida y la oferta real.</span>
    <a class="primary wide" id="paComprar" href="${esc(COMPRA_URL)}" target="_blank" rel="noopener">${COMPRA_TXT}</a>
    <a class="linklike" href="/entrevista/">Ver qué incluye</a>
  </div>`;
}
function pruebaAgotadaEnLog() {
  if (!S.prueba || $("#log .prueba-agotada")) return;
  S.pruebaAgotada = true;
  $("#log").insertAdjacentHTML("beforeend", pruebaAgotadaHTML(false));
  $("#paComprar")?.addEventListener("click", () => trackPrueba("reservar"));
  scrollLog();
}
function pruebaTurno(n) {
  const max = S.scene?.turnosMax || PRUEBA_TURNOS;
  if (S.prueba) $("#sceneName").textContent = n < max ? `Respuesta ${n + 1} de ${max}` : "Última respuesta enviada";
  if (n === max - 1) notice(S.prueba ? "Te queda una respuesta en esta prueba." : "Te queda una respuesta en esta medición.");
  if (n >= max) S.pruebaFin = true;
}
// El personaje terminó de responder la última: se cierra la escena cuando llegue la última corrección (máx. 6 s)
function terminarPrueba() {
  if (!(S.prueba || S.scene?.turnosMax) || !S.scene) return;
  try { vadNode?.pause(); } catch {}
  setState("thinking", "");
  const t0 = Date.now();
  const listo = () => {
    if (!S.scene) return;
    if (S.corrPend > 0 && Date.now() - t0 < 6000) { setTimeout(listo, 300); return; }
    if (S.prueba && S.finContado !== S.pruebaToken) { S.finContado = S.pruebaToken; trackPrueba("fin"); }   // una vez por prueba: se contaba en cada cierre
    $("#backBtn").click();
  };
  listo();
}
// Informe por correo: la persona deja su correo a cambio de su informe completo y la guía de las 12 preguntas.
// Lo que se ve en pantalla no cambia. La casilla va sin marcar (Ley 1581): sin ella no se envía nada.
const AUTORIZACION = "Autorizo a José P. Arango, responsable de Sala de Ensayo (lead10x), a usar mi correo para enviarme este informe y comunicaciones comerciales sobre Sala de Ensayo, según la política de privacidad. Puedo darme de baja cuando quiera.";
const INFORME_ACTIVO = true;   // encendido el 14-nov: la clave de Brevo ya está en los secretos de Supabase
function informeHTML(ev) {
  if (!INFORME_ACTIVO) return "";
  const d = S.infDraft || {};
  if (d.enviado && d.repetido) return `<div class="inf-form ok" role="status"><b>Ya enviamos el informe de esta prueba.</b><span class="muted small">Se envía uno por prueba, a la primera dirección que escribiste. Si no lo ves, mira en spam o promociones.</span></div>`;
  if (d.enviado && d.confirmar) return `<div class="inf-form ok" role="status"><b>Revisa tu correo y toca «Confirmar».</b><span class="muted small">Te enviamos un enlace a ${esc(d.email)}. Al tocarlo te llega tu informe con la guía. Si no lo ves en unos minutos, mira en spam o promociones.</span></div>`;
  if (d.enviado) return `<div class="inf-form ok" role="status"><b>Listo: revisa tu correo.</b><span class="muted small">Te enviamos tu informe a ${esc(d.email)}. Si no llega en unos minutos, mira en spam o promociones.</span></div>`;
  if (ev.corta) return "";   // sin evaluación no hay informe que enviar
  if (ev.failed) return `<p class="muted small">Primero intenta de nuevo la evaluación; luego te enviamos el informe.</p>`;
  return `<form class="inf-form" id="infForm" novalidate>
    <h2>¿A dónde te enviamos tu informe completo?</h2>
    <p class="muted small">Todas tus frases corregidas, tu evaluación y la guía <b>«Las 12 preguntas que te hacen en casi cualquier entrevista en inglés»</b>. Gratis.</p>
    <label for="infEmail">Tu correo</label>
    <input id="infEmail" type="email" autocomplete="email" autocapitalize="none" spellcheck="false" placeholder="tu@correo.com" value="${esc(d.email || "")}">
    <label class="inf-chk"><input type="checkbox" id="infOk" ${d.ok ? "checked" : ""}><span>${esc(AUTORIZACION).replace("política de privacidad", `<a href="/entrevista/privacidad.html" target="_blank" rel="noopener">política de privacidad</a>`)}</span></label>
    <input type="text" name="web" id="infWeb" tabindex="-1" autocomplete="off" aria-hidden="true" class="inf-trampa">
    <button class="primary wide" id="infGo" ${ev.loading ? "disabled" : ""}>${ev.loading ? "Preparando tu evaluación…" : "Enviarme mi informe"}</button>
    <p class="muted small" id="infMsg" role="status">Sin spam. Te das de baja cuando quieras.</p>
  </form>`;
}
function informeForm(scene, ev, list) {
  const f = $("#infForm"); if (!f) return;
  S.infDraft = S.infDraft || {};
  $("#infEmail").oninput = (e) => { S.infDraft.email = e.target.value; };
  $("#infOk").onchange = (e) => { S.infDraft.ok = e.target.checked; };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const email = $("#infEmail").value.trim(), msg = $("#infMsg"), btn = $("#infGo");
    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) { msg.textContent = "Revisa tu correo: parece que le falta algo."; $("#infEmail").focus(); return; }
    if (!$("#infOk").checked) { msg.textContent = "Para enviarte el informe necesitamos tu autorización: marca la casilla."; return; }
    const v = ev.v;
    const informe = {
      escena: scene.title, puntaje: v ? v.puntaje : null,
      criterios: v ? CRITERIOS.map(([k, t]) => ({ t, nota: v.criterios[k]?.nota, por_que: v.criterios[k]?.por_que_es })) : [],
      lo_mejor: v?.lo_mejor_es || "", reto: v?.reto_es || "", mejor: v?.mejor ? { dijiste: v.mejor.dijiste, mejor_en: v.mejor.mejor_en } : null,
      correcciones: list.map((c) => ({ dijiste: c.original, mejor: c.better, tip: c.tip || "" })),
    };
    let utm = {}; try { utm = JSON.parse(sessionStorage.getItem("espera:utm") || "{}"); } catch {}
    btn.disabled = true; btn.textContent = "Enviando…";
    try {
      const r = await fetch(`${CFG.SUPABASE_URL}/functions/v1/espera`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ evento: "informe", email, consentimiento: true, autorizacion: AUTORIZACION, pase: S.pruebaToken, sid: sidEmbudo(), interno: INTERNO, utm, informe, web: $("#infWeb").value }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || r.status);
      if (j.enviado === false) throw new Error("no_enviado");   // quedó guardado; al tocar otra vez se reintenta
      S.infDraft = { email, enviado: true, repetido: !!j.repetido, confirmar: !!j.confirmar };
      f.outerHTML = informeHTML(ev);
    } catch (err) {
      window.Fallos?.registrar("funcion", "espera-informe", String(err?.message || err));
      btn.disabled = false; btn.textContent = "Enviarme mi informe";
      msg.textContent = String(err?.message) === "rate_limited" ? "Ya pediste varios informes. Espera un momento e intenta de nuevo." : String(err?.message) === "no_enviado" ? "No pudimos enviarlo en este momento. Toca otra vez en un minuto." : String(err?.message) === "informe" ? "Tu informe aún no está listo: la evaluación necesita al menos 3 respuestas. Ensaya otra vez y vuelve a pedirlo." : "No se pudo enviar. Revisa tu conexión e intenta de nuevo.";
    }
  };
}
// El precio va justo después de los errores: es el momento en que la persona ve lo que le falta
// seguir: ya hay un botón principal arriba («Seguir»); la compra queda como segunda opción
function pruebaCierreHTML(ev, seguir) {
  // El formulario del informe va primero: quien toca comprar ya dejó su correo y no pierde su evaluación
  return `${informeHTML(ev)}<div class="prueba-cierre">
    <h2>${seguir ? "Ensaya la entrevista completa" : "Corrige estos errores antes de tu entrevista"}</h2>
    <p class="muted">Con tu acceso ensayas 30 días con tu hoja de vida y la oferta real, todas las etapas de la entrevista, y tus errores vuelven en tu repaso hasta que te salgan solos.</p>
    <a class="${seguir ? "ghost" : "primary"} wide" id="rcReservar" href="${esc(COMPRA_URL)}" target="_blank" rel="noopener">${COMPRA_TXT}</a>
    <button class="ghost wide" id="rcAgain">Ensayar otra vez</button>
    <button class="linklike" type="button" id="rcEntrar">Ya tengo acceso: entrar</button>
    <details class="mas"><summary>Reto de escucha · 20 segundos</summary>${retoEscuchaHTML()}</details>
  </div>`;
}
// Reto de escucha al cierre de la prueba: una pregunta del módulo «Entiende al reclutador» en el nivel más difícil
// (acento sudafricano + videollamada con ruido). Audio fijo ya grabado: no gasta voz por usuario.
const RETO_ESCUCHA = { id: "challenge", en: "Can you tell me about a time you faced a real challenge at work, and how you got through it?",
  es: "¿Me cuentas de una vez en que enfrentaste un reto real en el trabajo y cómo lo superaste?" };
function retoEscuchaHTML() {
  return `<div class="reto-escucha" id="reEsc">
    <p>En la entrevista real la pregunta llega por videollamada, con acento y con ruido. ¿La entiendes?</p>
    <button class="ghost wide" id="reOir">${IC.play || ""}Escuchar la pregunta</button>
    <div id="reResp" hidden>
      <button class="ghost wide" id="reSi">Sí, la entendí</button>
      <button class="ghost wide" id="reNo">No la entendí</button>
    </div>
    <div id="reFin" hidden></div>
  </div>`;
}
function retoEscuchaForm() {
  const box = $("#reEsc"); if (!box) return;
  const url = (n) => `audio/niveles/${RETO_ESCUCHA.id}_${n}.mp3`;
  let oido = false;
  $("#reOir").onclick = () => {
    speakEN(RETO_ESCUCHA.en, { rate: "0%", url: url(5) }).catch(() => {});
    if (!oido) { oido = true; trackPrueba("escucha_oir"); }
    $("#reResp").hidden = false;
  };
  const fin = (entendio) => {
    trackPrueba(entendio ? "escucha_si" : "escucha_no");
    $("#reResp").hidden = true; $("#reOir").hidden = true;
    const f = $("#reFin"); f.hidden = false;
    f.innerHTML = `<p>${entendio ? "Bien: esa es la versión más difícil, con acento sudafricano y ruido de llamada." : "Es normal: esa es la versión más difícil, con acento sudafricano y ruido de llamada. Escúchala lenta y con el texto:"}</p>
      <div class="nv-texto"><p class="en">${esc(RETO_ESCUCHA.en)}</p><p class="muted">${esc(RETO_ESCUCHA.es)}</p></div>
      <div class="nv-oir"><button class="chip" id="reLenta">${IC.play || ""}Lenta</button><button class="chip" id="reRuido">${IC.play || ""}Con ruido</button></div>
      <p class="muted">Con tu acceso: 12 preguntas como esta, cada una en 5 niveles, con acentos de Reino Unido, India, Australia, Irlanda, Escocia y Sudáfrica.</p>`;
    $("#reLenta").onclick = () => speakEN(RETO_ESCUCHA.en, { rate: "0%", url: url(1) }).catch(() => {});
    $("#reRuido").onclick = () => speakEN(RETO_ESCUCHA.en, { rate: "0%", url: url(5) }).catch(() => {});
    if (!entendio) speakEN(RETO_ESCUCHA.en, { rate: "0%", url: url(1) }).catch(() => {});
  };
  $("#reSi").onclick = () => fin(true);
  $("#reNo").onclick = () => fin(false);
}
function salirDePrueba() {
  try { sessionStorage.removeItem("sala:prueba"); } catch {}
  location.href = location.pathname;
}
function sidEmbudo() {
  let sid = "";
  try { sid = sessionStorage.getItem("espera:sid") || ""; if (!sid) { sid = crypto.randomUUID(); sessionStorage.setItem("espera:sid", sid); } } catch {}
  return sid;
}
// Embudo de la landing (función espera): solo cuenta el sitio publicado
function trackPrueba(donde) {
  if (location.hostname !== "sala.lead10x.com.co" || INTERNO) return;
  metaEvento(donde);
  fetch(`${CFG.SUPABASE_URL}/functions/v1/espera`, { method: "POST", headers: { "Content-Type": "application/json" }, keepalive: true,
    body: JSON.stringify({ evento: "prueba", donde, sid: sidEmbudo(), utm: Object.fromEntries(new URLSearchParams(location.search)) }) }).catch(() => {});
}
// Lo mínimo que necesita el repaso (repaso.js) de este módulo
async function ensureVoice() {
  unlockAudio();
  await azureToken();
  if (!AZ.synth) makeSynth();
}
let enNow = null;   // lo que suena por un botón «Escuchar»: tocar varias veces no acumula audio ni gasta voz de más
function speakEN(text, opts = {}) {
  const key = `${text}|${opts.voice || ""}|${opts.rate || ""}|${opts.url || ""}`;
  if (enNow && enNow.gen === S.gen) {
    if (enNow.key === key && Date.now() < enNow.until) return enNow.promise;
    stopSpeaking();   // otra frase, o una que quedó colgada: reemplaza en lugar de ponerse en fila
  }
  unlockAudio();                          // con el AudioContext suspendido el audio nunca termina y la cola queda bloqueada
  const voice = opts.voice || "en-US-AvaMultilingualNeural";
  const rate = opts.rate || "-8%";
  const doc = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-US"><voice name="${voice}"><prosody rate="${rate}">${conPausas(text, parseInt(rate, 10) <= LENTO)}</prosody></voice></speak>`;
  const now_ = { key, gen: S.gen, until: Date.now() + 12000 + text.length * 150 };
  now_.promise = new Promise((resolve) => speakItem({ text, gen: S.gen, ssml: doc, coach: true, plain: text, url: opts.url, onEnd: () => { if (enNow === now_) enNow = null; resolve(); } }));
  enNow = now_;
  return now_.promise;
}
// desdeCuenta: el nivel llegó del servidor; no se vuelve a subir
function setLevel(l, desdeCuenta = false) { S.level = l; store.set("level", l); if (!desdeCuenta) window.Estudio?.guardarNivel(l); }
// Resumen de «Cuenta y ajustes» con lo que está elegido
function paintPrefs() {
  const voz = { "-15": "Voz más lenta", "-8": "Voz un poco lenta", "0": "Voz natural", "8": "Voz un poco rápida" }[String(S.rate)] || "Voz natural";
  $("#prefsNow").textContent = `Nivel ${S.level} · ${voz.toLowerCase()}`;
}
// «Tu nivel» en Tú → Cuenta y ajustes: cambiarlo sin hacer el test
const NIVEL_NOMBRE = { A1: "Principiante", A2: "Básico", B1: "Intermedio", B2: "Intermedio alto", C1: "Avanzado", C2: "Casi nativo" };
function paintNivel() {
  for (const b of document.querySelectorAll("[data-nivel]")) { const on = b.dataset.nivel === S.level; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); }
  const t = store.get("lastTest", null);
  $("#nivelNombre").textContent = `${S.level} · ${NIVEL_NOMBRE[S.level] || ""}${t ? ` · tu último test dio ${t.nivel}` : ""}`;
}
window.Sala = {
  ojoClave, limiteMsg, deslizable, cerrarDeslizadas, tactil,
  pase: () => S.pase, estadoPase,
  cerrarSesion, claveCreada: () => { enlaceClave = false; },
  // Botón de compra con el aviso de pagar con el mismo correo (lo usa «Prepara tu entrevista» con el pase vencido)
  compraHTML: () => (COMPRA_URL ? `<a class="primary wide" href="${esc(COMPRA_URL)}" target="_blank" rel="noopener">Comprar otro pase · 15 conversaciones y 30 días</a>${mismoCorreo()}` : ""),
  // Lo que una escena deja guardado en este equipo: voz elegida y reto pendiente
  olvidarEscena(id, titulos) {
    delete S.voices[id]; store.set("voices", S.voices);
    const retos = store.get("retos", {}); for (const t of titulos) delete retos[t]; store.set("retos", retos);
  },
  sb: () => sb, show, anuncia, ensureVoice, speakEN, leerCorreccion, escucharUnaVez, similarity, notice, fnFetch, store, esc,
  azure: () => ({ token: AZ.token, region: AZ.region, refresh: () => azureToken() }),
  backHome: () => {
    const back = S.backTo; S.backTo = null;
    $("#reviewBack").textContent = "‹ Volver"; $("#reviewBack").setAttribute("aria-label", "Volver");
    if (back && window.Estudio) Estudio.reopen(back); else { renderHome(); show("home"); }
  },
  hourLabel,
  stopAudio: stopSpeaking,
  soltarMic,                        // al salir del repaso o antes de abrir otro micrófono: nunca dos a la vez
  level: () => S.level, setLevel,
  startScene,                       // (escena, { ya }) · acepta escenas propias: {id, title, name, who, desc, persona, open, voice, returnTo?}; ya = empieza a hablar en ese toque
  rate: () => S.rate,
};

// Espera a que carguen todos los scripts: boot usa Estudio y Repaso, que van después de este archivo.
// En la prueba sin sesión no hacen falta para empezar: la tarjeta sale ya y ellos terminan de bajar detrás.
if (window.PRUEBA_YA) boot(); else document.addEventListener("DOMContentLoaded", boot);
})();
