/* Sala de Ensayo · Modo entrevista
   Expediente (hoja de vida, oferta, preguntas, historias), corrección de cómo te vendes,
   simulacro con informe e índice de preparación. Nunca se inventan datos; el audio no se guarda. */
(() => {
"use strict";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const E = () => window.Estudio;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (s) => document.querySelector(s);
const SIM = "Simulacro de entrevista";
const TITULO = "Prepara tu entrevista";
const BACK = "‹ Tu carpeta";
const BIEN = 75;   // desde aquí una respuesta ya convence
const CV_MIN = 150, OFERTA_MIN = 80;   // los mismos mínimos del servidor
const P = { row: null, intentos: [], sims: [], hist: null, archivo: [] };
let run = 0;   // cambia con cada pantalla: lo que llegue tarde no pinta sobre otra

/* Todo lo que la persona escribe y aún no está en su cuenta vive en una sola clave del teléfono, que se borra al cerrar sesión:
   el formulario de la carpeta y, en «escrito», lo demás ({ texto o campos, iniciado }). Se guarda con cada tecla: nada depende de salir bien. */
const BORRADOR = "prepBorrador";
const borrador = () => { const b = Sala.store.get(BORRADOR, null); return b && (b.cv || b.oferta || b.cargo) ? b : null; };
const ponBorrador = (b) => { const escrito = Sala.store.get(BORRADOR, null)?.escrito; Sala.store.set(BORRADOR, b || escrito ? { ...b, escrito } : null); };
const escrito = (k) => Sala.store.get(BORRADOR, null)?.escrito?.[k] ?? null;
function anotar(k, v) {   // v = null: ya está a salvo o se vació
  const b = Sala.store.get(BORRADOR, null), e = { ...b?.escrito };
  if (v) e[k] = { ...v, iniciado: P.row?.iniciado ?? null }; else if (k in e) delete e[k]; else return;
  Sala.store.set(BORRADOR, { ...b, escrito: Object.keys(e).length ? e : undefined });
}
// Un campo suelto: trae lo último que se escribió en él y lo sigue guardando
function recordar(id, k) {
  const el = document.getElementById(id), x = escrito(k);
  if (x) el.value = x.texto;
  el.addEventListener("input", () => anotar(k, el.value.trim() ? { texto: el.value } : null));
}
const RECUPERADO = `<p class="small muted">Aquí está lo último que escribiste.</p>`;
// Al borrar una carpeta se va también lo suyo que quedó en el teléfono
function olvidarCarpeta(c) {
  const b = Sala.store.get(BORRADOR, null); if (!b) return;
  const de = (x) => Date.parse(x?.iniciado) === Date.parse(c.iniciado);
  for (const k of ["cv", "oferta"]) if (b[k] && b[k].trim() === (c[k] || "").trim()) b[k] = "";
  for (const k in b.escrito || {}) if (de(b.escrito[k])) delete b.escrito[k];
  Sala.store.set(BORRADOR, b);
}

let alSalir = null;   // lo que una pantalla deja por cerrar (guardar el borrador, quitar un oyente)
const cerrar = () => { run++; const f = alSalir; alSalir = null; f?.(); };
const aInicio = () => { cerrar(); E().reopen(); };
const scr = (title, sub, back, label) => { cerrar(); E()._screen(title, sub, back || aInicio, label || "‹ Inicio"); return run; };
const paint = (h) => E()._body(h);
const on = (id, fn) => E()._on(id, fn);
const sb = () => Sala.sb();
const preguntas = () => P.row?.analisis?.preguntas ?? [];
const historias = () => P.row?.historias ?? [];
const respuestas = (id) => P.intentos.filter((x) => x.tipo === "respuesta" && x.pregunta_id === id);
const mejor = (id) => { const r = respuestas(id); return r.length ? Math.max(...r.map((x) => x.puntaje ?? 0)) : null; };
const deHoy = (r) => { const ini = new Date().setHours(0, 0, 0, 0); return r.some((x) => Date.parse(x.creado) >= ini); };
// Un solo orden para el plan, el resultado y la pantalla Hoy: la que abre toda entrevista, las del cargo y las demás
const ordenar = (qs) => [...qs.filter((q) => q.id === "u1"), ...qs.filter((q) => q.tipo === "cargo"), ...qs.filter((q) => q.tipo === "universal" && q.id !== "u1")];
const pendientes = (qs, intentosDe) => ordenar(qs).filter((q) => !intentosDe(q.id).some((x) => (x.puntaje ?? 0) >= BIEN));
const completa = (h) => !!(h.situacion?.trim() && h.accion?.trim() && h.resultado?.trim());
/* Avance de cada historia: sus prácticas se guardan con la pregunta h1…h5 */
const deHistoria = (i) => respuestas("h" + (i + 1));
/* En voz alta: respuestas grabadas con el micrófono (marcadas desde v81) + cada respuesta de un simulacro */
const enVoz = (r) => r.filter((x) => x.evaluacion?.en_voz === true).length;
const vecesEnVoz = () => enVoz(P.intentos.filter((x) => x.tipo === "respuesta"))
  + P.intentos.filter((x) => x.tipo === "simulacro").reduce((a, x) => a + (x.evaluacion?.respuestas?.length ?? 0), 0);
const avanceTxt = (r) => (r.length > 1 ? `${r[0].puntaje} → ${r[r.length - 1].puntaje}` : r.length ? `${r[0].puntaje}` : "");
/* Tablero: en el último intento de cada pregunta o historia, cuántas respuestas cumplen cada criterio */
function tablero() {
  const ult = new Map();
  for (const x of P.intentos) if (x.tipo === "respuesta" && x.evaluacion?.criterios) ult.set(x.pregunta_id, x.evaluacion.criterios);
  const n = ult.size;
  const filas = CRIT.map(([k, l]) => {
    let si = 0, parcial = 0;
    for (const c of ult.values()) { if (c[k]?.estado === "si") si++; else if (c[k]?.estado === "parcial") parcial++; }
    return { k, l, si, parcial };
  });
  const flojo = n ? filas.reduce((a, b) => (b.si + b.parcial / 2 < a.si + a.parcial / 2 ? b : a)) : null;
  return { n, filas, flojo: flojo && flojo.si < n ? flojo : null };
}
const CONSEJO = {
  hecho: "Empieza por un caso real: dónde, cuándo y qué estaba pasando.",
  accion: "Di «I», no «we»: lo que hiciste tú, con verbos de acción.",
  resultado: "Cierra con un número: tiempo, dinero, porcentaje o cantidad de personas.",
  relacion: "Termina conectando con el cargo: por qué eso sirve en este puesto.",
};
/* ---------------- hoja de vida desde un archivo: el texto se saca en el teléfono, nada se sube hasta crear el expediente ---------------- */
const LIB_PDF = "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js";
const LIB_PDF_W = "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js";
const LIB_DOCX = "https://cdn.jsdelivr.net/npm/mammoth@1.6.0/mammoth.browser.min.js";
const cargado = {};
const cargar = (src) => cargado[src] ||= new Promise((ok, mal) => {
  const t = document.createElement("script"); t.src = src; t.onload = ok; t.onerror = () => { delete cargado[src]; mal(new Error("lib")); };
  document.head.appendChild(t);
});
async function textoDeArchivo(f) {
  const nombre = (f.name || "").toLowerCase();
  if (f.type === "application/pdf" || nombre.endsWith(".pdf")) {
    await cargar(LIB_PDF);
    const lib = window.pdfjsLib; lib.GlobalWorkerOptions.workerSrc = LIB_PDF_W;
    const doc = await lib.getDocument({ data: await f.arrayBuffer() }).promise;
    const paginas = [];
    for (let i = 1; i <= Math.min(doc.numPages, 8); i++) {
      const c = await (await doc.getPage(i)).getTextContent();
      // Cada renglón del PDF en su línea: así las fechas y los cargos no quedan pegados
      let linea = "", y = null; const out = [];
      for (const it of c.items) { const yy = it.transform?.[5]; if (y != null && Math.abs(yy - y) > 2) { out.push(linea); linea = ""; } linea += (linea && !linea.endsWith(" ") ? " " : "") + it.str; y = yy; }
      out.push(linea); paginas.push(out.map((l) => l.trim()).filter(Boolean).join("\n"));
    }
    return paginas.join("\n\n");
  }
  if (nombre.endsWith(".docx") || f.type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    await cargar(LIB_DOCX);
    return (await window.mammoth.extractRawText({ arrayBuffer: await f.arrayBuffer() })).value;
  }
  if (nombre.endsWith(".txt") || f.type.startsWith("text/")) return await f.text();
  throw new Error("tipo");
}
const friendly = {
  cv_corta: "Cuéntanos un poco más: tu último cargo, qué hacías y un logro.",
  oferta_corta: "Pega el texto completo de la oferta.",
  sin_cargo: "Escribe el cargo o pega el aviso.",
  muy_corta: "Esa respuesta es muy corta para evaluarla.",
  rate_limited: "Vas muy rápido. Espera un minuto e inténtalo de nuevo.",
  creando: "Todavía se está armando una carpeta. Espera a que termine y vuelve a intentarlo.",
  carpeta_cambio: "Tu carpeta cambió desde otro equipo. La volví a cargar: revisa y vuelve a intentarlo.",
  db: "No pude crear la carpeta nueva y no cambié nada. Inténtalo de nuevo.",
  tope_carpetas: "Ya tienes 30 carpetas anteriores. Borra alguna en «Tus carpetas anteriores» para crear otra.",
};
// Con el pase vencido, el aviso trae cómo seguir
const fallaHTML = (j) => E()._err(failMsg(j)) + (j?.error === "sin_horas" ? `<div class="stack">${Sala.compraHTML?.() || ""}</div>` : "");
const failMsg = (j) => Sala.limiteMsg(j) || friendly[j?.error] || "No pude completar eso. Revisa tu conexión e inténtalo de nuevo.";

async function load() {
  const [a, c, d] = await Promise.all([
    sb().from("expediente").select("*").maybeSingle(),
    sb().from("sesiones").select("evaluacion,inicio").eq("escena", SIM).not("evaluacion", "is", null).order("inicio", { ascending: false }).limit(200),
    sb().from("expediente_archivo").select("id,cargo,empresa,fecha,entrada,creado,iniciado,archivado").order("archivado", { ascending: false }).limit(200),
  ]);
  if (a.error) throw a.error;
  try { P.pase = (await sb().from("pases").select("activo,vence,segundos_total,segundos_usados").maybeSingle()).data || null; } catch { P.pase = null; }
  P.row = a.data;
  P.archivo = d.error ? [] : (d.data ?? []);
  // Solo los intentos de esta carpeta: los de otra oferta tenían otras preguntas (se conservan, no se mezclan).
  // Se piden filtrados: con varias carpetas, el tope de filas ya no alcanza para todos.
  let q = sb().from("expediente_intentos").select("*").order("creado", { ascending: true }).limit(800);
  if (P.row?.iniciado) q = q.eq("expediente_iniciado", P.row.iniciado);
  const [b, todos] = await Promise.all([q, sb().from("expediente_intentos").select("creado,expediente_iniciado").eq("tipo", "simulacro").order("creado", { ascending: false }).limit(300)]);
  P.intentos = b.data ?? [];
  // Inglés de los simulacros de ESTA carpeta: cada simulacro deja un intento «simulacro» al pedir su informe (hasta
  // 7 días después si quedó pendiente). Cada sesión se asigna al informe que la sigue más de cerca, sea de la carpeta
  // que sea, y cuenta aquí solo si ese informe es de esta carpeta.
  const infs = (todos.data ?? []).map((x) => ({ t: Date.parse(x.creado), c: x.expediente_iniciado ? Date.parse(x.expediente_iniciado) : null }));
  const mia = P.row?.iniciado ? Date.parse(P.row.iniciado) : null;
  P.sims = (c.data ?? []).slice().reverse().filter((x) => {
    const t0 = Date.parse(x.inicio);
    if (!mia || t0 < mia) return false;
    const sig = infs.filter((i) => i.t >= t0 && i.t - t0 < 8 * 864e5).sort((p, q2) => p.t - q2.t)[0];
    return !!sig && sig.c === mia;
  });
  if (d.error) P.archivoError = true; else P.archivoError = false;
}

const cargarCarpeta = () => Promise.race([load(), sleep(15000).then(() => { throw new Error("tope"); })]);   // con la red colgada, que aparezca «Intentar otra vez»

async function abrir(luego) {
  const g = scr(TITULO, "", null);
  paint(`<p class="muted">Abriendo tu carpeta…</p>`);
  try { await cargarCarpeta(); } catch { if (g === run) { paint(E()._err("No pude abrir tu carpeta. Revisa tu conexión.") + `<button class="primary wide" id="pRetry">Intentar otra vez</button>`); on("pRetry", () => abrir(luego)); } return; }
  if (g === run) luego();
}
// El servidor da por caída toda carpeta con más de 5 minutos armándose. La que se envió hace poco desde aquí se cuenta con este mismo reloj
const atascada = (r) => Date.now() - (Date.parse(P.espera?.iniciado) === Date.parse(r.iniciado) ? P.espera.t0 : Date.parse(r.actualizado)) > 300000;
function segunEstado() {
  if (!P.row) return start();
  if (P.row.estado === "creando") return atascada(P.row) ? createFailed() : waitCreate(P.row);
  if (P.row.estado === "error") return createFailed();
  hub();
}
const open = () => abrir(segunEstado);
// Para la pantalla Hoy: consulta corta, sin tocar P (si la carpeta está abierta, no la pisa con datos viejos)
async function siguiente() {
  const { data: r, error } = await sb().from("expediente").select("estado,cargo,fecha,iniciado,actualizado,analisis->preguntas").maybeSingle();
  if (error) throw error;
  if (r?.estado === "creando") return atascada(r) ? null : { estado: "creando" };
  if (r?.estado !== "listo") return null;
  const { data: ints, error: e2 } = await sb().from("expediente_intentos").select("pregunta_id,puntaje,creado").eq("tipo", "respuesta").eq("expediente_iniciado", r.iniciado).limit(800);
  if (e2) throw e2;
  const de = (id) => ints.filter((x) => x.pregunta_id === id);
  const pend = pendientes(r.preguntas ?? r.analisis?.preguntas ?? [], de);
  const q = pend.find((x) => !deHoy(de(x.id))) || pend[0];
  return { estado: "listo", iniciado: r.iniciado, cargo: r.cargo, fecha: r.fecha, dias: diasHasta(r.fecha), id: q?.id ?? null, en: q?.en ?? null, tipo: q ? "pregunta" : "simulacro" };
}
// Desde Hoy: abre esa pregunta si la carpeta sigue siendo la misma; si no, la carpeta como esté
const responder = (id, iniciado) => abrir(() => {
  const q = P.row?.estado === "listo" && Date.parse(P.row.iniciado) === Date.parse(iniciado) && preguntas().find((x) => x.id === id);
  if (q) practice(q, { desde: "inicio" }); else segunEstado();
});

/* ---------------- entrada ---------------- */
function start() {
  if (!paseEstado().vencido) return form();
  scr(TITULO, "", null);
  paint(`<h1>Tu entrevista en inglés</h1><div class="notice" data-kind="warn">Tu pase ya no está vigente: para crear una carpeta necesitas un pase activo.</div><div class="stack" id="pCompra">${Sala.compraHTML?.() || ""}</div>`);
  paintAnteriores("pCompra");
}
// Debajo de la entrada: las carpetas anteriores, para volver a una sin crear otra
function paintAnteriores(tras) {
  if (!P.archivo.length) return;
  document.getElementById(tras).insertAdjacentHTML("afterend", `<button class="ghost wide" id="pAnt">Ver tus carpetas anteriores (${P.archivo.length})</button>`);
  on("pAnt", anteriores);
}
// Un solo formulario para la primera carpeta y para otra oferta. El servidor saca el cargo y la empresa del aviso.
function form(nueva = false) {
  const g = scr(nueva ? "Otra oferta" : TITULO, "", nueva ? hub : null, nueva ? BACK : null);
  const previo = borrador(), cvActual = nueva ? P.row?.cv || "" : "", cv = previo?.cv || cvActual, oferta = previo?.oferta || "";
  paint(`<h1>${nueva ? "Arma otra carpeta" : "Arma tu carpeta"}</h1>
    <p class="muted">${nueva ? `Tu carpeta de ${esc(P.row?.cargo || "ahora")} queda guardada en Tus carpetas anteriores. En la nueva, los puntajes empiezan de cero.` : "Con esto preparamos las preguntas que te harían. Tarda cerca de un minuto."}</p>
    ${previo ? RECUPERADO : ""}
    <h2>Tu hoja de vida</h2>
    <input id="fArchivo" type="file" accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain" class="sr">
    <label class="ghost wide subir" for="fArchivo">${IC.pen}Subir mi hoja de vida (PDF o Word)</label>
    <p class="small muted" id="fArchivoMsg" role="status">${!previo?.cv && cvActual ? "Trajimos la hoja de vida de tu carpeta actual. Cámbiala si la actualizaste." : "Con la hoja de vida completa tus historias salen mejor."}</p>
    <button class="linklike prep-enlace" id="fPegar">${cv ? "Ver o cambiar el texto" : "No tengo el archivo: pego el texto o la resumo"}</button>
    <div class="stack" id="fCvCaja" hidden><label for="fCv">Texto de tu hoja de vida</label>
      <textarea id="fCv" rows="8" maxlength="12000" placeholder="Escribe unas líneas en español: tu último cargo y empresa, qué hacías, y un logro con su número. Ej.: Analista en una aseguradora, 4 años. Hacía el reporte semanal de ventas…">${esc(cv)}</textarea>
      <p class="small muted" id="fCuenta" aria-live="off"></p></div>
    <label for="fCargo">¿Para qué cargo te preparas? (o pega el aviso abajo)</label>
    <input id="fCargo" maxlength="120" placeholder="Ej.: Analista de datos" value="${esc(previo?.cargo || "")}">
    <details class="prefs prep-mas" id="fOfertaCaja" ${oferta ? "open" : ""}><summary>¿Ya tienes el aviso? Pégalo y las preguntas salen de ahí</summary>
      <div class="stack"><label for="fOferta">Texto completo del aviso</label><textarea id="fOferta" rows="6" maxlength="8000" placeholder="Pega aquí el aviso">${esc(oferta)}</textarea></div></details>
    <p class="muted small">Tu hoja de vida se guarda en tu cuenta y se procesa con inteligencia artificial para preparar tus respuestas. Puedes borrarla cuando quieras. La app solo usa datos que estén en lo que pegas.</p>
    <div id="fErr"></div>
    <button class="primary wide" id="fGo">${nueva ? "Crear la carpeta nueva" : "Crear mi carpeta"}</button>`);
  if (!nueva) paintAnteriores("fGo");
  const v = (id) => document.getElementById(id).value.trim();
  const faltan = () => CV_MIN - v("fCv").length;
  const contar = () => { $("#fCuenta").textContent = faltan() > 0 ? `${faltan() === 1 ? "Falta 1 carácter" : `Faltan ${faltan()} caracteres`}` : ""; };
  const verCv = () => { $("#fCvCaja").hidden = false; $("#fPegar").hidden = true; contar(); };
  // Borrador: traer el aviso obliga a salir de la app, y el teléfono puede cerrarla. Al enviar, queda el de la carpeta creada.
  let espera = 0, tocado = false;
  const guardar = () => {
    clearTimeout(espera);
    if (!tocado) return;
    // La hoja de vida que vino de la carpeta no se copia: si la carpeta se borra, no debe quedar aquí
    const b = { cv: v("fCv") === cvActual.trim() ? "" : v("fCv"), oferta: v("fOferta"), cargo: v("fCargo"), iniciado: null };
    ponBorrador(b.cargo || b.oferta || b.cv ? b : null);
  };
  const cambio = () => { tocado = true; clearTimeout(espera); espera = setTimeout(guardar, 400); };
  const oculta = () => { if (document.hidden) guardar(); };
  document.addEventListener("visibilitychange", oculta);
  alSalir = () => { guardar(); document.removeEventListener("visibilitychange", oculta); };
  for (const id of ["fCv", "fCargo", "fOferta"]) document.getElementById(id).oninput = () => { cambio(); $("#fErr").innerHTML = ""; if (id === "fCv") contar(); };
  on("fPegar", () => { verCv(); $("#fCv").focus(); });
  $("#fArchivo").onchange = async (e) => {
    const f = e.target.files?.[0], msg = $("#fArchivoMsg"); if (!f) return;
    msg.className = "small muted"; msg.textContent = `Leyendo «${f.name}»…`;
    try {
      const t = (await textoDeArchivo(f)).replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
      if (g !== run) return;
      const palabras = (t.match(/\S+/g) || []).length;
      verCv();
      if (palabras < 30) { msg.className = "small"; msg.textContent = "No encontré texto en ese archivo: puede ser una imagen escaneada. Súbelo en Word o pega el texto."; return; }
      $("#fCv").value = t.slice(0, 12000); $("#fErr").innerHTML = ""; contar(); cambio();
      msg.className = "small ok"; msg.textContent = `Listo: leí ${palabras} palabras. Revisa abajo que esté todo bien antes de crear tu carpeta.`;
    } catch (x) {
      if (g !== run) return;
      verCv(); msg.className = "small"; msg.textContent = x?.message === "tipo" ? "Ese tipo de archivo no lo puedo leer. Usa PDF o Word (.docx)." : "No pude leer el archivo. Revisa tu conexión o pega el texto.";
    } finally { e.target.value = ""; }
  };
  on("fGo", async () => {
    const btn = $("#fGo"), datos = { cv: v("fCv"), oferta: v("fOferta"), cargo: v("fCargo") };
    // Las mismas reglas que el servidor, antes de enviar: el aviso aparece sin esperar, junto al campo que falta
    const falta = faltan() > 0 ? "cv_corta" : datos.oferta ? (datos.oferta.length < OFERTA_MIN ? "oferta_corta" : null) : datos.cargo.length < 3 ? "sin_cargo" : null;
    if (falta) {
      if (falta === "cv_corta") verCv(); else if (falta === "oferta_corta") $("#fOfertaCaja").open = true;
      const el = document.getElementById({ cv_corta: "fCv", oferta_corta: "fOferta", sin_cargo: "fCargo" }[falta]);
      el.after($("#fErr"));
      $("#fErr").innerHTML = E()._err(falta === "cv_corta" ? `Cuéntanos un poco más: ${faltan() === 1 ? "falta 1 carácter" : `faltan ${faltan()} caracteres`}. Escribe tu último cargo, qué hacías y un logro.` : friendly[falta]);
      if (falta === "cv_corta") $("#fCuenta").textContent = "";   // ya lo dice el aviso
      el.focus({ preventScroll: true }); el.scrollIntoView({ block: "center" });
      return;
    }
    guardar(); btn.before($("#fErr")); $("#fErr").innerHTML = ""; btn.disabled = true; btn.textContent = "Enviando…";
    try {
      const r = await Sala.fnFetch("entrevista", { modo: "crear", entrada: datos.oferta ? "oferta" : "preparo", ...datos, level: Sala.level() });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw j;
      // Borrador de lo enviado: si la carpeta nueva falla, puede reintentar sin volver a pegar nada
      tocado = false; clearTimeout(espera);
      ponBorrador({ ...datos, iniciado: j.iniciado || null });
      P.espera = { iniciado: j.iniciado, t0: Date.now() };
      if (g === run) waitCreate({ iniciado: j.iniciado, cargo: datos.cargo });
    } catch (j) { if (g !== run) return; $("#fErr").innerHTML = fallaHTML(j); btn.disabled = false; btn.textContent = nueva ? "Crear la carpeta nueva" : "Crear mi carpeta"; }
  });
}
const PASOS_CREAR = [[0, "Leyendo tu hoja de vida"], [15, "Buscando tus historias reales"], [35, "Armando las preguntas que te harían"], [60, "Conectando tus historias con el cargo"], [90, "Últimos detalles"]];
const U1 = { id: "u1", tipo: "universal", en: "Tell me about yourself.", es: "Háblame de ti.", por_que_es: "Es casi siempre la primera: define cómo te escuchan el resto de la entrevista." };   // copia de la del servidor
async function waitCreate(fila) {
  const g = scr(TITULO, "Creando tu carpeta", null), misma = (x) => Date.parse(x?.iniciado) === Date.parse(fila.iniciado);
  // La primera respuesta no espera a la carpeta: con el cargo alcanza para revisarla
  const primera = fila.cargo && !paseEstado().vencido && !(misma(P.row) && respuestas("u1").length);
  paint(`<h1>Estoy armando tu carpeta</h1>
    <ol class="pasos-crear" id="cPasos">${PASOS_CREAR.map(([, t]) => `<li>${t}</li>`).join("")}</ol>
    <p class="muted small" id="cSeg" aria-live="off">Suele tardar cerca de un minuto.</p>
    ${primera ? `<div class="prep-sigue"><span class="lbl">Mientras tanto, responde la primera</span><b class="rc-q" lang="en">${esc(U1.en)}</b><span class="muted">Casi siempre es la primera pregunta de una entrevista.</span><div id="cErr"></div><button class="primary wide" id="cYa">Responder ahora</button></div>` : ""}
    <p class="muted small">Puedes salir: la carpeta se sigue armando y la encuentras lista al volver.</p>`);
  on("cYa", async () => {
    const b = $("#cYa"); b.disabled = true; b.textContent = "Abriendo…";
    try { await cargarCarpeta(); } catch { if (g === run) { $("#cErr").innerHTML = E()._err("No pude abrir la pregunta. Revisa tu conexión."); b.disabled = false; b.textContent = "Responder ahora"; } return; }
    if (g !== run) return;
    if (P.row?.estado === "creando") practice(U1, { desde: "espera" }); else segunEstado();
  });
  // El contador sigue donde iba al volver; el límite de espera cuenta desde que se abre esta pantalla
  const entro = Date.now(), t0 = misma(P.espera) ? P.espera.t0 : Math.min(entro, Math.max(entro - 240000, Date.parse(fila.iniciado) || entro));
  const pintar = () => {
    const s = Math.round((Date.now() - t0) / 1000), k = PASOS_CREAR.filter(([d]) => s >= d).length - 1;
    document.querySelectorAll("#cPasos li").forEach((li, i) => { li.className = i < k ? "hecho" : i === k ? "ahora" : ""; li.toggleAttribute("aria-current", i === k); });
    const el = $("#cSeg"); if (el) el.textContent = s < 60 ? `Van ${s} segundos. Suele tardar cerca de un minuto.` : `Van ${s} segundos. Esta vez va más lento; sigo esperando.`;
  };
  pintar();
  while (g === run && Date.now() - entro < 240000) {
    await sleep(3500);
    if (g !== run) return;
    pintar();
    let row = null;
    try { ({ data: row } = await sb().from("expediente").select("estado").maybeSingle()); } catch {}
    if (g !== run) return;
    if (row?.estado === "listo") return open();   // si la nueva falló, la carpeta trae la marca fallo_nueva y hub() lo dice
    if (row?.estado === "error") return createFailed();
  }
  if (g === run) createFailed();
}
async function createFailed() {
  const g = scr(TITULO, "", null);
  let arch = [];
  try { arch = (await sb().from("expediente_archivo").select("id,cargo").order("archivado", { ascending: false }).limit(1)).data ?? []; } catch {}
  if (g !== run) return;
  const ant = arch[0];
  paint(E()._err("No se pudo crear la carpeta.") + (ant ? `<p class="muted">Tu carpeta de <b>${esc(ant.cargo || "antes")}</b> está guardada, sin perder nada.</p><div id="pVErr"></div><button class="primary wide" id="pVolverAnt">Volver a mi carpeta de ${esc(ant.cargo || "antes")}</button>` : "")
    + `<button class="${ant ? "ghost" : "primary"} wide" id="pAgain">${borrador() ? "Intentar otra vez con lo que escribiste" : "Empezar otra vez"}</button>`);
  on("pVolverAnt", async () => {
    const { data: r, error } = await sb().rpc("recuperar_expediente", { p_id: ant.id });
    if (error || r !== "ok") { $("#pVErr").innerHTML = E()._err(r === "creando" ? "La carpeta nueva todavía puede estar armándose. Espera unos minutos y vuelve a intentarlo." : "No pude volver a tu carpeta. Revisa tu conexión e inténtalo de nuevo."); return; }
    open();
  });
  on("pAgain", async () => {
    let row = null;
    try { ({ data: row } = await sb().from("expediente").select("estado,actualizado,iniciado,cargo").maybeSingle()); } catch {}
    if (row?.estado === "listo") return open();
    if (row?.estado === "creando" && !atascada(row)) return waitCreate(row);   // todavía trabaja: no se pisa lo que está por terminar
    start();   // la carpeta que falló se reemplaza al crear la nueva
  });
}

// Estado del pase visto desde el Modo entrevista: sin conversaciones no hay simulacro; vencido, no hay carpeta nueva
const paseEstado = () => {
  const a = P.pase, b = window.Sala?.pase?.(), p = a && b && Date.parse(b.vence) > Date.parse(a.vence) ? b : a || b;   // si lo renovó con la carpeta abierta, vale el nuevo
  if (!p) return { agotado: false, vencido: false };
  return { vencido: p.activo === false || Date.now() >= Date.parse(p.vence), agotado: p.segundos_usados >= p.segundos_total };
};
// Toda escritura en la carpeta activa lleva su «iniciado»: si cero filas cambiaron, la carpeta ya no es la que se ve.
// Con tope de 8 s: con la red colgada se avisa en vez de esperar sin fin, y el envío se cancela para que no llegue tarde sobre uno nuevo.
async function guardarCarpeta(patch, ctl = new AbortController()) {
  const tope = new Promise((r) => { ctl.signal.onabort = () => r({ error: "tope" }); }), reloj = setTimeout(() => ctl.abort(), 8000);
  try {
    const { data, error } = await Promise.race([tope, sb().from("expediente").update({ ...patch, actualizado: new Date().toISOString() })
      .eq("user_id", P.row.user_id).eq("iniciado", P.row.iniciado).select("iniciado").abortSignal(ctl.signal)]);
    return error ? "error" : data?.length ? "ok" : "cambio";
  } catch { return "error"; } finally { clearTimeout(reloj); }
}
// rescate: { titulo, texto } de lo que se estaba guardando. La carpeta que se abre puede no tener esa pregunta o esa historia
function carpetaCambio(rescate = null) {
  P.rescate = rescate; P.aviso = friendly.carpeta_cambio; open();
}

/* ---------------- índice y plan: los calcula el código, siempre con la misma fórmula ---------------- */
function indice() {
  const qs = preguntas();
  const buenas = qs.filter((q) => (mejor(q.id) ?? 0) >= BIEN).length;
  const pPreg = qs.length ? Math.round((buenas / qs.length) * 30) : 0;
  const hs = historias();
  const pHist = Math.round((hs.filter(completa).length / 5) * 20);
  const venta = P.intentos.filter((x) => x.tipo === "simulacro").pop()?.puntaje ?? null;
  const ingles = P.sims[P.sims.length - 1]?.evaluacion?.puntaje ?? null;
  const pSim = Math.round(((venta ?? 0) * 0.25) + ((ingles ?? 0) * 0.25));
  return { total: pPreg + pHist + pSim, pPreg, pHist, pSim, buenas, venta, ingles };
}
const etapa = (n) => (n >= 85 ? "Listo para tu entrevista" : n >= 70 ? "Casi listo" : n >= 40 ? "En camino" : "Empezando");
function diasHasta(fecha) {
  if (!fecha) return null;
  return Math.round((new Date(fecha + "T00:00:00") - new Date().setHours(0, 0, 0, 0)) / 86400000);
}
/* La meta del día se cuenta en respuestas (preguntas e historias distintas intentadas hoy). Lo intentado hoy sale de la lista y,
   si sigue por debajo de 75, vuelve mañana. El simulacro va aparte: es lo que sigue cuando ya no quedan respuestas para hoy. */
function plan() {
  const d = diasHasta(P.row?.fecha), conFecha = d != null && d >= 0, corto = conFecha && d <= 2;
  const nombre = corto ? "Plan de 48 horas" : conFecha && d <= 7 ? "Plan de 7 días" : "Plan semanal";
  const qHoy = preguntas().filter((q) => deHoy(respuestas(q.id))), hHoy = historias().filter((h, i) => deHoy(deHistoria(i)));
  const hechas = qHoy.length + hHoy.length;
  let qs = pendientes(preguntas(), respuestas).filter((q) => !qHoy.includes(q)).map((q) => ({ k: "q", q }));
  let hs = historias().map((h, i) => ({ k: "h", i, h })).filter((t) => !completa(t.h) && !hHoy.includes(t.h));
  if (corto) { qs = qs.slice(0, Math.max(0, 8 - qHoy.length)); hs = hs.slice(0, Math.max(0, 3 - hHoy.length)); }
  // Primero hablar: la que abre toda entrevista y luego dos preguntas por cada historia incompleta
  const tareas = qs[0]?.q.id === "u1" ? [qs.shift()] : [];
  while (qs.length || hs.length) tareas.push(...qs.splice(0, 2), ...hs.splice(0, 1));
  const base = tareas.length + hechas;
  const cupo = Math.min(base, conFecha && d > 0 ? Math.max(3, Math.ceil(base / d)) : 5);
  return { nombre, d, sigue: hechas < cupo ? tareas[0] : null, hechas, cupo, total: tareas.length };
}

/* ---------------- expediente ---------------- */
const FLECHA = `<svg class="go" aria-hidden="true"><use href="#i-chev"/></svg>`;
function hub() {
  scr(TITULO, "", null);
  const ix = indice(), pl = plan(), a = P.row.analisis || {}, hs = historias(), { agotado, vencido } = paseEstado(), flojo = tablero().flojo;
  const cuando = pl.d == null ? "" : pl.d < 0 ? "La fecha de tu entrevista ya pasó" : pl.d === 0 ? "Tu entrevista es hoy" : pl.d === 1 ? "Tu entrevista es mañana" : `Faltan ${pl.d} días`;
  const reqs = a.requisitos || [];
  const lbl = { cubierto: "Con evidencia", parcial: "Evidencia parcial", sin_evidencia: "Sin evidencia" };
  const aviso = P.aviso; P.aviso = null;
  const fallo = P.row.analisis?.fallo_nueva;
  if (fallo) {   // se muestra una vez y se borra la marca (atada a esta carpeta)
    const { fallo_nueva, ...resto } = P.row.analisis; P.row.analisis = resto;
    guardarCarpeta({ analisis: resto }).catch(() => {});
  }
  const rescate = P.rescate; P.rescate = null;
  const borr = borrador();   // sin «iniciado» es algo escrito y sin enviar, no una carpeta que falló
  const reintento = fallo && borr?.iniciado && (!fallo.iniciado || Date.parse(borr.iniciado) === Date.parse(fallo.iniciado));
  if (borr?.iniciado && !fallo && Date.parse(borr.iniciado) === Date.parse(P.row.iniciado)) ponBorrador(null);   // la nueva salió bien
  const pend = !vencido && pendiente(), color = pend || reintento ? "ghost" : "primary";   // un solo botón naranja: si hay algo por recuperar, es ese
  const t = pl.sigue, usa = P.pase ? `<p class="muted small centro">Usa 1 conversación de tu pase.</p>` : "";
  const meta = `${pl.nombre}${pl.cupo ? ` · hoy llevas ${Math.min(pl.hechas, pl.cupo)} de ${pl.cupo} ${pl.cupo === 1 ? "respuesta" : "respuestas"}` : ""}`;
  const sigue = vencido ? `<div class="notice" data-kind="warn"><b>Tu pase ya no está vigente.</b> Tu carpeta sigue guardada; para volver a practicarla necesitas un pase activo.</div><div class="stack">${Sala.compraHTML?.() || ""}</div>`
    : t ? `<div class="prep-sigue"><span class="lbl">Lo que sigue</span><b class="rc-q" lang="en">${esc(t.k === "q" ? t.q.en : t.h.pregunta_en)}</b><span class="muted">${esc(t.k === "q" ? t.q.es : `Con tu historia «${t.h.titulo}»`)}</span>
      <button class="${color} wide" id="pSigue">${t.k === "q" ? "Responder ahora" : "Contar esta historia"}</button><span class="muted small">${esc(meta)}</span></div>`
    : `<div class="prep-sigue"><b>✓ ${pl.total ? "Lo de hoy está hecho." : "Completaste todo lo pendiente del plan."}</b>${agotado ? "" : `<span class="muted">${pl.total ? "Si quieres más, haz un simulacro." : "Repite un simulacro antes de la entrevista."}</span><button class="${color} wide" id="pSim">Hacer el simulacro</button>${usa}`}<span class="muted small">${esc(meta)}</span></div>`;
  const sim = vencido ? "" : agotado ? `<p class="muted small">Usaste las 15 conversaciones de tu pase; el simulacro vuelve con otro pase. Tus preguntas e historias siguen aquí.</p>`
    : t ? `<div><button class="ghost wide" id="pSim">Hacer un simulacro con voz</button>${usa}</div>` : "";
  paint(`${aviso ? `<div class="notice" data-kind="warn" role="status">${esc(aviso)}</div>` : ""}${rescate ? `<details class="prefs prep-mas"><summary>Lo que habías escrito</summary><div class="stack"><b>${esc(rescate.titulo)}</b><span style="white-space:pre-wrap">${esc(rescate.texto)}</span></div></details>` : ""}${fallo ? `<div class="notice" data-kind="warn" role="status"><b>No se pudo crear tu carpeta${fallo.cargo ? ` de ${esc(fallo.cargo)}` : " nueva"}.</b> Esta carpeta sigue como estaba, sin perder nada.${reintento ? `<button class="primary wide" id="pReintento">Intentar otra vez con lo que escribiste</button>` : " Puedes intentarlo otra vez con «Preparar otra oferta»."}</div>` : ""}
    <div><h1>${esc(P.row.cargo || "Tu entrevista")}</h1>
    <p class="muted">${esc([P.row.empresa, cuando].filter(Boolean).join(" · "))}${cuando ? " · " : "</p><p>¿Cuándo es tu entrevista? "}<button class="linklike prep-fecha" id="pFecha">${cuando ? "Cambiar" : "Poner la fecha"}</button></p></div>
    ${pend ? `<div class="notice" data-kind="info"><b>Tienes un simulacro sin informe.</b> Quedó guardado en este teléfono. <button class="primary wide" id="pPend">Pedir el informe</button><button class="linklike prep-enlace" id="pPendNo">Descartarlo</button></div>` : ""}
    ${sigue}${sim}
    <button class="li lesson prep-fila" id="pAv"><span><b>${ix.total} de 100 · ${esc(etapa(ix.total))}</b><span class="meta">${flojo ? `Lo que más te sube ahora: ${esc(flojo.l.toLowerCase())}` : "Tu avance"}</span></span>${FLECHA}</button>
    <div class="tiles one">
      <button class="tile" id="pQs"><span class="ic" aria-hidden="true"><svg><use href="#i-chat"/></svg></span><span><b>Las 20 preguntas</b><small>${ix.buenas} de ${preguntas().length} ya convencen (75 o más)</small></span></button>
      <button class="tile" id="pHs"><span class="ic" aria-hidden="true"><svg><use href="#i-pen"/></svg></span><span><b>Tus 5 historias</b><small>${hs.filter(completa).length} de ${hs.length} completas</small></span></button>
      <button class="tile" id="pKit"><span class="ic" aria-hidden="true"><svg><use href="#i-flag"/></svg></span><span><b>Para el día de la entrevista</b><small>Guion de salario y correo de agradecimiento</small></span></button>
    </div>
    ${a.resumen_es || reqs.length ? `<details class="prefs prep-mas"><summary>Lo que pide este cargo</summary><div class="stack">${a.resumen_es ? `<span>${esc(a.resumen_es)}</span>` : ""}${reqs.length ? `<div class="list">${reqs.map((r) => `<div class="li"><span>${esc(r.requisito_es)}</span><span class="meta">${r.origen === "tipico" ? "Típico del cargo · " : ""}${esc(lbl[r.estado] || "")}${r.evidencia_es ? " · " + esc(r.evidencia_es) : ""}</span></div>`).join("")}</div>` : ""}</div></details>` : ""}
    <details class="prefs prep-mas"><summary>¿Otra entrevista? Tus carpetas</summary><div class="stack">
      <button class="ghost wide" id="pOtra">Preparar otra oferta</button>
      ${P.archivo.length ? `<button class="ghost wide" id="pAnt">Tus carpetas anteriores (${P.archivo.length})</button>` : ""}
      ${P.archivoError ? `<p class="muted small">No pude cargar tus carpetas anteriores ahora; siguen guardadas. Vuelve a abrir «${TITULO}» para verlas.</p>` : ""}
      <button class="linklike prep-enlace" id="pDel">Borrar esta carpeta</button></div></details>`);
  on("pPend", () => afterSim());
  on("pPendNo", () => { Sala.store.set(PENDIENTE, null); hub(); });
  on("pSigue", () => (t.k === "q" ? practice(t.q, { desde: "carpeta" }) : practice(deHistoriaQ(t.i), { desde: "carpeta", historia: t.i })));
  on("pFecha", fechaEditar); on("pSim", simulacro); on("pQs", questions); on("pHs", stories); on("pKit", kit); on("pAv", avance); on("pDel", borrar);
  on("pReintento", () => form(true)); on("pOtra", otraOferta); on("pAnt", anteriores);
}
function tableroHTML() {
  const t = tablero();
  if (!t.n) return "";
  return `<h2>Tus 4 criterios</h2>
    <p class="muted small">En el último intento de cada una de tus ${t.n} ${t.n === 1 ? "respuesta practicada" : "respuestas practicadas"}.</p>
    <div class="crit-tab">${t.filas.map((f) => `<div class="crit-f${t.flojo?.k === f.k ? " flojo" : ""}"><span class="crit-l">${esc(f.l)}</span><span class="crit-b" role="img" aria-label="${f.si} de ${t.n} lo cumplen, ${f.parcial} a medias"><i style="width:${Math.round((f.si / t.n) * 100)}%"></i><i class="m" style="width:${Math.round((f.parcial / t.n) * 100)}%"></i></span><span class="crit-n">${f.si}/${t.n}</span></div>`).join("")}</div>
    ${t.flojo ? `<div class="reto"><span class="lbl">Lo que más te sube el puntaje ahora: ${esc(t.flojo.l.toLowerCase())}</span><span>${esc(CONSEJO[t.flojo.k])}</span></div>` : `<p class="muted small">Tus respuestas cumplen los 4 criterios. Ahora sostenlo en un simulacro completo.</p>`}`;
}
async function guardarFecha(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v || "")) { $("#fdErr").innerHTML = E()._err("Elige una fecha."); return; }
  const r = await guardarCarpeta({ fecha: v });
  if (r === "cambio") return carpetaCambio();
  if (r !== "ok") { $("#fdErr").innerHTML = E()._err("No se pudo guardar. Inténtalo de nuevo."); return; }
  P.row.fecha = v; hub();
}
function fechaEditar() {
  scr("Fecha de la entrevista", "", hub, BACK);
  paint(`<label for="fdIn">Fecha de la entrevista</label><input id="fdIn" type="date" value="${esc(P.row.fecha || "")}"><div id="fdErr"></div>
    <button class="primary wide" id="fdOk">Guardar</button><button class="ghost wide" id="fdQuitar">Todavía no tengo fecha</button>`);
  on("fdOk", () => guardarFecha($("#fdIn").value));
  on("fdQuitar", async () => {
    const r = await guardarCarpeta({ fecha: null });
    if (r === "cambio") return carpetaCambio();
    if (r !== "ok") { $("#fdErr").innerHTML = E()._err("No se pudo guardar. Inténtalo de nuevo."); return; }
    P.row.fecha = null; hub();
  });
}
function borrar() {
  scr("Borrar carpeta", "", hub, BACK);
  paint(`<h1>¿Borrar esta carpeta?</h1><p class="muted">Se borran la hoja de vida, la oferta, las historias y los intentos de <b>${esc(P.row.cargo || "esta carpeta")}</b>. ${P.archivo.length ? "Tus carpetas anteriores no se tocan. " : ""}No se puede deshacer.</p>
    <p class="muted small">Si solo quieres prepararte para otro cargo, usa «Preparar otra oferta»: esta carpeta se guarda sin borrar nada.</p>
    <div id="dErr"></div><button class="primary wide" id="dNo">Cancelar</button><button class="ldanger wide" id="dYes">Sí, borrar esta carpeta</button>`);
  on("dNo", hub);
  on("dYes", async () => {
    $("#dYes").disabled = true;
    try {
      // Carpeta e intentos en una sola transacción, solo si sigue siendo la que se ve (desde otro equipo pudo cambiar)
      const { data: rb, error: eb } = await sb().rpc("borrar_expediente_activo", { p_iniciado: P.row.iniciado });
      if (eb) throw 0;
      if (rb === "cambio") return carpetaCambio();
      if (rb !== "ok") throw 0;
      olvidarCarpeta(P.row); P.row = null; P.intentos = []; start();
    } catch { $("#dErr").innerHTML = E()._err("No se pudo borrar. Inténtalo de nuevo."); $("#dYes").disabled = false; }
  });
}

/* ---------------- otra oferta y carpetas anteriores ---------------- */
function otraOferta() {
  if (!paseEstado().vencido) return form(true);
  scr("Otra oferta", "", hub, BACK);
  paint(`<h1>Arma otra carpeta</h1><div class="notice" data-kind="warn">Tu pase ya no está vigente: para crear una carpeta nueva necesitas un pase activo. Tu carpeta actual y las anteriores siguen guardadas.</div>${Sala.compraHTML?.() || ""}`);
}
const fechaC = (iso) => (iso ? new Date(iso).toLocaleDateString("es", { day: "numeric", month: "short", year: "numeric" }) : "");
function anteriores() {
  const back = P.row ? hub : start;
  scr("Tus carpetas anteriores", "", back, P.row ? BACK : "‹ Volver");
  paint(P.archivo.length ? `<p class="muted">Cada carpeta guarda sus historias, respuestas y puntajes. Puedes volver a una y seguir donde la dejaste.</p>
    <div class="list">${P.archivo.map((x) => `<button class="li lesson" data-arch="${esc(x.id)}"><span>${esc(x.cargo || "Carpeta sin cargo")}</span><span class="meta">${esc(x.empresa ? x.empresa + " · " : "")}Creada el ${esc(fechaC(x.iniciado))} · guardada el ${esc(fechaC(x.archivado))}</span></button>`).join("")}</div>`
    : `<p class="muted">No tienes carpetas anteriores.</p>`);
  for (const b of document.querySelectorAll("[data-arch]")) b.onclick = () => carpetaAnterior(b.dataset.arch);
}
async function carpetaAnterior(id) {
  const g = scr("Carpeta anterior", "", anteriores, "‹ Carpetas");
  paint(`<p class="muted">Abriendo…</p>`);
  const [a, b] = await Promise.all([
    sb().from("expediente_archivo").select("*").eq("id", id).maybeSingle(),
    sb().from("expediente_intentos").select("tipo,pregunta_id,puntaje,creado,expediente_iniciado").eq("expediente_iniciado", (P.archivo.find((c) => c.id === id) || {}).iniciado || "1970-01-01").order("creado", { ascending: true }).limit(800),
  ]);
  if (g !== run) return;
  const x = a.data;
  if (!x) { paint(E()._err(a.error ? "No pude abrir esa carpeta; sigue guardada. Revisa tu conexión e inténtalo de nuevo." : "No encontré esa carpeta. Puede que la hayas borrado.")); return; }
  const ints = (b.data ?? []).filter((i) => i.expediente_iniciado === x.iniciado);
  const qs = x.analisis?.preguntas ?? [], hs = x.historias ?? [];
  const best = (qid) => { const r = ints.filter((i) => i.tipo === "respuesta" && i.pregunta_id === qid); return r.length ? Math.max(...r.map((i) => i.puntaje ?? 0)) : null; };
  const buenas = qs.filter((q) => (best(q.id) ?? 0) >= BIEN).length;
  const sims = ints.filter((i) => i.tipo === "simulacro").length;
  paint(`<h1>${esc(x.cargo || "Carpeta anterior")}</h1>
    <p class="muted">${esc(x.empresa ? x.empresa + " · " : "")}Creada el ${esc(fechaC(x.iniciado))}</p>
    <div class="kpis"><div><small>Preguntas</small><b>${buenas}/${qs.length}</b></div><div><small>Historias</small><b>${hs.filter(completa).length}/5</b></div><div><small>Simulacros</small><b>${sims}</b></div></div>
    <div id="aErr"></div>
    <button class="primary wide" id="aVolver">Volver a esta carpeta</button>
    ${P.row ? `<p class="muted small">Tu carpeta actual (${esc(P.row.cargo || "sin cargo")}) pasa a «Tus carpetas anteriores», sin perder nada.</p>` : ""}
    <h2>Sus historias</h2>
    ${hs.length ? hs.map((h) => `<div class="rc-ctx"><b>${esc(h.titulo || "Historia")}</b><span>${esc([h.situacion, h.accion, h.resultado].filter(Boolean).join(" "))}</span></div>`).join("") : `<p class="muted">Sin historias.</p>`}
    <button class="linklike" id="aDel">Borrar esta carpeta anterior</button>`);
  on("aVolver", async () => {
    const btn = $("#aVolver"); btn.disabled = true; btn.textContent = "Cambiando de carpeta…";
    const { data: r, error } = await sb().rpc("recuperar_expediente", { p_id: id });
    if (error || r !== "ok") {
      $("#aErr").innerHTML = E()._err(r === "creando" ? "Tu carpeta nueva todavía se está armando. Espera a que termine y vuelve a intentarlo." : "No pude cambiar de carpeta. Revisa tu conexión e inténtalo de nuevo.");
      btn.disabled = false; btn.textContent = "Volver a esta carpeta"; return;
    }
    open();
  });
  on("aDel", () => {
    scr("Borrar carpeta anterior", "", () => carpetaAnterior(id), "‹ Volver");
    paint(`<h1>¿Borrar la carpeta de ${esc(x.cargo || "este cargo")}?</h1><p class="muted">Se borran su hoja de vida, la oferta, sus historias y sus intentos. Tu carpeta actual no se toca. No se puede deshacer.</p>
      <div id="adErr"></div><button class="primary wide" id="adNo">Cancelar</button><button class="ldanger wide" id="adYes">Sí, borrarla</button>`);
    on("adNo", () => carpetaAnterior(id));
    on("adYes", async () => {
      $("#adYes").disabled = true;
      // Una sola transacción en el servidor: si desde otro equipo esta carpeta se acaba de reabrir, no se borra nada
      const { data: rb, error } = await sb().rpc("borrar_expediente_archivado", { p_id: id });
      if (rb === "no_existe") { P.aviso = "Esa carpeta ya no estaba entre las anteriores (quizá la reabriste en otro equipo). No borré nada."; return open(); }
      if (error || rb !== "ok") { $("#adErr").innerHTML = E()._err("No se pudo borrar. Inténtalo de nuevo."); $("#adYes").disabled = false; return; }
      olvidarCarpeta(x); P.archivo = P.archivo.filter((c) => c.id !== id);
      anteriores();
    });
  });
}

/* ---------------- preguntas y corrección ---------------- */
// El número va a la derecha; con progreso, del primer intento al mejor
const puntos = (r) => { if (!r.length) return ""; const p = r[0].puntaje ?? 0, m = Math.max(...r.map((x) => x.puntaje ?? 0)); return `<b class="pf-n"><span class="sr">${m > p ? "Del primer intento al mejor:" : "Mejor puntaje:"} </span>${m > p ? `${p} → ${m}` : m}</b>`; };
function questions() {
  scr("Las 20 preguntas", "", hub, BACK);
  const qs = ordenar(preguntas());
  const fila = (q) => `<button class="li lesson prep-fila" data-q="${esc(q.id)}"><span><span lang="en">${esc(q.en)}</span><span class="meta">${q.tipo === "cargo" ? "De este cargo · " : ""}${esc(q.es)}</span></span>${puntos(respuestas(q.id))}</button>`;
  const grupo = (va) => { const l = qs.filter((q) => va(mejor(q.id))); return { n: l.length, h: `<div class="list">${l.map(fila).join("")}</div>` }; };
  const mal = grupo((m) => m != null && m < BIEN), sin = grupo((m) => m == null), bien = grupo((m) => m >= BIEN);
  paint(`${mal.n ? `<h2>Para mejorar</h2>${mal.h}` : ""}${sin.n ? `<h2>Sin practicar</h2>${sin.h}` : ""}${bien.n ? `<details class="prefs prep-mas" ${mal.n || sin.n ? "" : "open"}><summary>Ya convencen (75 o más): ${bien.n}</summary><div class="stack">${bien.h}</div></details>` : ""}`);
  for (const b of document.querySelectorAll("[data-q]")) b.onclick = () => practice(qs.find((q) => q.id === b.dataset.q), { desde: "preguntas" });
}
// A dónde vuelve la práctica según desde dónde se abrió (opts.desde). «espera» e «informe» recargan la carpeta.
const VUELTAS = {
  carpeta: () => [hub, BACK], preguntas: () => [questions, "‹ Preguntas"], historias: () => [stories, "‹ Historias"],
  inicio: () => [aInicio, "‹ Inicio"], espera: () => [open, BACK], informe: () => [open, BACK],
};
const deHistoriaQ = (i) => { const h = historias()[i]; return { id: "h" + (i + 1), en: h.pregunta_en, es: h.pregunta_es }; };
function practice(q, opts) {
  if (paseEstado().vencido) return segunEstado();   // el servidor no la revisaría: la carpeta dice cómo seguir
  const clave = ["r", q.id, historias()[opts.historia]?.titulo, q.en].join("|"), previo = escrito(clave);
  const g = scr("Responde en inglés", "", ...VUELTAS[opts.desde]());
  let rec = null, pron = null, voz = false, parcial = "", reloj = 0, ocupado = false, grabo = false;
  paint(`<p class="rc-q" lang="en">${esc(q.en)}</p><p class="muted">${esc(q.es || "")}</p>
    ${opts.consejo ? `<div class="reto"><span class="lbl">Esta vez</span><span>${esc(opts.consejo)}</span></div>` : q.por_que_es ? `<p class="muted small">${esc(q.por_que_es)}</p>` : ""}
    <button class="replay" id="pListen">Escuchar la pregunta</button>
    <button class="primary wide" id="pRec" aria-live="off">Responder en voz alta</button>
    <p id="pVivo" class="prep-vivo" lang="en" aria-live="off" hidden></p>
    <button class="linklike prep-enlace" id="pSin" hidden>Detener sin enviar</button>
    <button class="linklike prep-enlace" id="pEscribir">Prefiero escribir</button>
    <div id="pErr"></div>
    <div class="stack" id="pCaja" hidden>${previo ? RECUPERADO : ""}<label for="pAns">Tu respuesta en inglés</label>
      <textarea id="pAns" rows="6" maxlength="2500" lang="en"></textarea>
      <button class="primary wide" id="pGo">Revisar mi respuesta</button></div>`);
  const ta = $("#pAns"), bRec = $("#pRec"), bGo = $("#pGo"), caja = $("#pCaja"), vivo = $("#pVivo"), bSin = $("#pSin");
  const aviso = (m) => { $("#pErr").innerHTML = m ? E()._err(m) : ""; };
  const reposo = (conCampo) => {   // con el campo a la vista, lo naranja es revisar
    if (conCampo) caja.hidden = false;
    clearInterval(reloj); rec = null; ocupado = false;
    bRec.className = `${caja.hidden ? "primary" : "ghost"} wide`; bRec.textContent = grabo ? "Grabar otra vez" : "Responder en voz alta";
    bRec.disabled = bGo.disabled = false; bGo.textContent = "Revisar mi respuesta";
    vivo.hidden = bSin.hidden = true; $("#pEscribir").hidden = !caja.hidden;
  };
  // Lo que dejó la toma: el texto final o, si no llegó, lo que ya se veía. Si no hay nada, la toma anterior no se toca.
  const recibir = (x) => {
    // Si la voz se cortó, solo llegan los tramos confirmados: vale más lo que ya se veía en pantalla
    const t = x?.error && parcial.length > (x.text || "").length ? parcial : x?.text || parcial; parcial = "";
    if (t) { pron = x?.text ? x : null; voz = true; ta.value = t; guardar(); }
    return !!t;
  };
  const guardar = () => anotar(clave, ta.value.trim() ? { texto: ta.value, voz } : null);
  const nada = (x) => { reposo(true); aviso(x?.error || "No escuché nada. Revisa el permiso del micrófono o escribe tu respuesta."); };
  async function terminar() {
    const r = rec; rec = null; clearInterval(reloj); ocupado = true;
    bRec.disabled = true; bSin.hidden = true; bRec.textContent = "Terminando…";
    r.stop();
    return Promise.race([r.promise, sleep(4000).then(() => null)]);   // si Azure no confirma, se sigue con lo que hay
  }
  async function grabar() {
    let mia = null, t0 = 0;
    const listo = () => {   // el micrófono ya está abierto: antes de esto se perdería el comienzo
      if (t0 || rec !== mia || g !== run) return;
      t0 = Date.now(); bRec.disabled = false; bRec.classList.add("grabando"); bSin.textContent = "Detener sin enviar";
      const tic = () => { if (g !== run) return clearInterval(reloj); const s = Math.floor((Date.now() - t0) / 1000); bRec.textContent = `● ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} · Listo, revisar`; };
      tic(); reloj = setInterval(tic, 1000);
    };
    aviso(""); parcial = ""; grabo = true; caja.hidden = true;
    bRec.className = "primary wide"; bRec.disabled = true; bRec.textContent = "Abriendo el micrófono…";
    vivo.textContent = ""; vivo.hidden = bSin.hidden = false; $("#pEscribir").hidden = true; bSin.textContent = "Cancelar";
    Sala.stopAudio();   // que no se grabe la pregunta
    mia = rec = E()._recognize({ maxMs: 180000, onListo: listo, onPartial: (t) => { if (g !== run || (rec !== mia && !ocupado)) return; parcial = t; vivo.textContent = t; listo();
      if (t.length > ta.value.length) anotar(clave, { texto: t, voz: true });   // por si la app se cierra o sales a mitad de la toma
    } });
    const x = await mia.promise;
    if (g !== run || rec !== mia) return;   // ya la tomó revisar() o «Detener sin enviar»
    if (!recibir(x)) return nada(x);
    reposo(true);   // se cortó sola (3 minutos o la conexión): no se envía, queda escrita para decidir
    if (x?.error) aviso(x.limite ? x.error : "La grabación se cortó. Revisa lo que alcanzó a quedar o graba otra vez.");
  }
  async function revisar() {
    if (ocupado) return;
    aviso("");
    if (rec) { const x = await terminar(); if (g !== run) return; if (!recibir(x)) return nada(x); }
    const texto = ta.value.trim();
    if (texto.length < 8) { reposo(true); return aviso(friendly.muy_corta); }
    ocupado = true; bRec.disabled = bGo.disabled = true; bRec.classList.remove("grabando"); (caja.hidden ? bRec : bGo).textContent = "Revisando…";
    const ini = P.row.iniciado, ctl = new AbortController(), tope = setTimeout(() => ctl.abort(), 90000);
    try {
      const r = await Sala.fnFetch("entrevista", { modo: "vender", iniciado: ini, pregunta_id: q.id, pregunta: q.en, texto, historia: opts.historia ?? null, voz, level: Sala.level() }, ctl.signal);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw j;
      // Ya está en su cuenta: cuenta en la carpeta aunque la persona haya salido mientras se revisaba
      if (escrito(clave)?.texto.trim() === texto) anotar(clave, null);
      if (P.row?.iniciado === ini) P.intentos.push({ tipo: "respuesta", pregunta_id: q.id, puntaje: j.puntaje, creado: new Date().toISOString(), evaluacion: j.evaluacion });
      if (g !== run) {
        if (!$("#study").hidden && $("#pQs")) { const w = $("#studyWrap"), y = w.scrollTop; hub(); w.scrollTop = y; }   // la carpeta está a la vista: se pone al día
        else if (!$("#home").hidden) Sala.backHome();
        return;
      }
      result(q, opts, j, pron);
    } catch (j) {
      if (g !== run) return;
      if (j?.error === "carpeta_cambio") return opts.desde === "espera" ? open() : carpetaCambio({ titulo: q.en, texto });
      reposo(true); $("#pErr").innerHTML = fallaHTML(j);   // lo dicho queda en el campo: se reintenta sin volver a grabar
    } finally { clearTimeout(tope); }
  }
  ta.oninput = guardar;
  if (previo) { ta.value = previo.texto; voz = !!previo.voz; reposo(true); }
  on("pListen", () => { if (!rec) E()._say(q.en); });
  on("pRec", () => (rec ? revisar() : grabar()));
  on("pSin", async () => { const x = await terminar(); if (g === run) reposo(recibir(x)); });
  on("pEscribir", () => { reposo(true); ta.focus(); });
  on("pGo", revisar);
}
const SIGNO = { si: ["✓", "Sí"], parcial: ["◐", "A medias"], no: ["✕", "Falta"] };
const CRIT = [["hecho", "Hecho concreto"], ["accion", "Lo que tú hiciste"], ["resultado", "Resultado con número"], ["relacion", "Relación con el cargo"]];
const marks = (t) => esc(t).replace(/\[([^\]]+)\]/g, `<mark class="ph">[$1]</mark>`);
// Qué sigue tras una respuesta: otra historia si venía de una, otra pregunta sin intentar hoy o la carpeta
function despuesDe(q, { desde, historia }) {
  if (desde === "espera") return ["Volver a mi carpeta", open];
  if (historia != null) {
    const i = historias().findIndex((h, k) => k !== historia && (mejor("h" + (k + 1)) ?? 0) < BIEN && !deHoy(deHistoria(k)));
    if (i >= 0) return ["Siguiente historia", () => practice(deHistoriaQ(i), { desde, historia: i })];
  }
  const s = pendientes(preguntas(), respuestas).find((x) => x.id !== q.id && !deHoy(respuestas(x.id)));
  return s ? ["Siguiente pregunta", () => practice(s, { desde })] : ["Volver a tu carpeta", desde === "informe" ? open : hub];
}
function result(q, opts, j, pron) {
  scr("Cómo te vendiste", "", ...VUELTAS[opts.desde]());
  const v = j.evaluacion, ing = v.ingles?.better ? v.ingles : null, [sigTxt, sig] = despuesDe(q, opts), otra = j.puntaje < BIEN;
  const cmp = j.primero != null ? `Primer intento ${j.primero} · ahora ${j.puntaje}` : "Primer intento";
  const adj = v.adjetivos_sin_prueba || [], falt = v.preguntas_faltantes_es || [], usa = v.usa_expediente_es || [];
  const natural = ing ? `${ing.natural ? `<span class="muted small">Más natural: <span class="en">${esc(ing.natural)}</span></span>` : ""}${ing.tip_es ? `<span class="muted small">${esc(ing.tip_es)}</span>` : ""}` : "";
  const detalle = (adj.length || falt.length ? `<div class="rc-ctx"><b>Datos que te faltan</b><ul class="ul">${adj.map((a) => `<li><em lang="en">${esc(a.frase_en)}</em>: ${esc(a.pide_es)}</li>`).join("")}${falt.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>` : "")
    + (ing?.ok ? `<div class="rc-ctx"><b>✓ Tu inglés está correcto</b><span class="en">${esc(ing.better)}</span>${natural}</div>` : natural ? `<div class="rc-ctx"><b>Más sobre tu inglés</b>${natural}</div>` : "");
  paint(`<div class="prep-ix"><b>${j.puntaje}</b><span><strong>${esc(cmp)}</strong><small>Puntaje de 0 a 100 con 4 criterios</small></span></div>
    <div class="list">${CRIT.map(([k, l]) => { const c = v.criterios[k]; const s = SIGNO[c.estado] || SIGNO.no; return `<div class="li"><span><b aria-hidden="true">${s[0]}</b> ${esc(l)}: ${s[1]}</span>${c.estado === "si" ? "" : `<span class="meta">${esc(c.por_que_es)}</span>`}</div>`; }).join("")}</div>
    <div class="reto"><span class="lbl">Para el próximo intento</span><span>${esc(v.siguiente_es)}</span></div>
    <div class="rc-ctx"><b>Tu versión más fuerte</b><span class="en">${marks(v.version_fuerte_en)}</span>
      ${/\[/.test(v.version_fuerte_en) ? `<span class="muted small">Lo que está entre corchetes solo lo sabes tú. Cámbialo por tu dato real.</span>` : ""}
      ${(v.confirmar || []).length ? `<span class="small"><b>Confirma antes de decirlo:</b> ${v.confirmar.map((n) => `«${esc(n)}»`).join(", ")} ${v.confirmar.length === 1 ? "no aparece" : "no aparecen"} en tu hoja de vida. Si es exacto, ten a mano cómo lo mediste: en la entrevista te lo pueden preguntar.</span>` : ""}
      ${usa.length ? `<span class="muted small">Tomado de tu carpeta, confírmalo: ${esc(usa.join("; "))}</span>` : ""}
      <button class="replay" id="rListen">Escuchar</button></div>
    ${ing && !ing.ok ? `<div class="rc-ctx"><b>Tu inglés, corregido</b><span class="en">${esc(ing.better)}</span></div>` : ""}
    ${detalle ? `<details class="prefs prep-mas"><summary>Ver el detalle</summary><div class="stack">${detalle}</div></details>` : ""}
    ${pron?.palabras?.length ? `<details class="prefs prep-mas"><summary>Tu pronunciación</summary><div class="stack">${E()._scores(pron)}${E()._words(pron.palabras)}</div></details>` : ""}
    <div class="el-barra"><button class="${otra ? "primary" : "ghost"}" id="rAgain">Intentarlo otra vez</button><button class="${otra ? "ghost" : "primary"}" id="rSig">${esc(sigTxt)}</button></div>`);
  on("rListen", () => E()._say(v.version_fuerte_en.replace(/\[[^\]]*\]/g, "...")));
  on("rAgain", () => practice(q, { ...opts, consejo: v.siguiente_es }));
  on("rSig", sig);
}

/* ---------------- historias ---------------- */
function stories() {
  scr("Tus 5 historias", "", hub, BACK);
  const hs = historias();
  paint(`<p class="muted">Salen de tu hoja de vida. Corrige lo que no sea exacto y completa lo que falte: solo tú conoces esos datos.</p>
    <div class="list">${hs.map((h, i) => `<button class="li lesson" data-h="${i}"><span>${esc(h.titulo)}</span><span class="meta">${completa(h) ? "Completa" : "Falta información"}${deHistoria(i).length ? ` · puntaje ${avanceTxt(deHistoria(i))}${enVoz(deHistoria(i)) ? ` · ${enVoz(deHistoria(i))} en voz alta` : ""}` : " · sin practicar"}${escrito("h|" + h.titulo) ? " · con cambios por guardar" : ""}</span></button>`).join("")}</div>`);
  for (const b of document.querySelectorAll("[data-h]")) b.onclick = () => story(Number(b.dataset.h));
}
const CAMPOS = [["situacion", "Qué estaba pasando", "El problema o la situación"], ["accion", "Qué hiciste tú", "Lo que hiciste personalmente"], ["resultado", "Qué cambió", "El resultado, con el número exacto si lo tienes"]];
function story(i) {
  const h = historias()[i], lista = completa(h), clave = "h|" + h.titulo, previo = escrito(clave);
  const campo = ([k, l, ph]) => `<label for="h-${k}">${l}</label><textarea id="h-${k}" rows="3" maxlength="900" placeholder="${esc(ph)}">${esc(previo?.[k] ?? h[k])}</textarea>`;
  const vacios = CAMPOS.filter(([k]) => !h[k]?.trim()), llenos = CAMPOS.filter(([k]) => h[k]?.trim());
  let guardando = null, fallo = false;
  const leer = () => Object.fromEntries(CAMPOS.map(([k]) => [k, document.getElementById("h-" + k).value.trim()]));
  const igual = (n) => CAMPOS.every(([k]) => n[k] === (h[k] || "").trim());
  // true si ya no queda nada por guardar. «editada» solo con cambios reales: sus cifras son de la persona (otra oferta las respeta)
  const save = async () => {
    const n = leer();
    if (igual(n)) { anotar(clave, null); return true; }
    const list = historias().slice(); list[i] = { ...h, ...n, editada: true };
    const b = $("#hPr"); b.disabled = true; b.textContent = "Guardando…"; $("#hErr").innerHTML = "";
    guardando = new AbortController(); const r = await guardarCarpeta({ historias: list }, guardando); guardando = null;
    if (g !== run) return false;   // salió sin esperar: lo escrito sigue en el teléfono
    b.disabled = false; b.textContent = "Contarla en inglés";
    if (r === "cambio") { carpetaCambio({ titulo: h.titulo, texto: CAMPOS.map(([k]) => n[k]).filter(Boolean).join("\n\n") }); return false; }
    if (r !== "ok") { fallo = true; $("#hErr").innerHTML = E()._err("No se pudo guardar en tu cuenta. Lo que escribiste queda en este teléfono. Inténtalo de nuevo; si sigue sin conexión, vuelve a tocar «‹ Historias» y sales."); $("#hErr").scrollIntoView({ block: "center" }); return false; }
    P.row.historias = list;
    const m = leer(); if (CAMPOS.every(([k]) => m[k] === n[k])) anotar(clave, null);   // lo que escribió mientras se guardaba sigue pendiente
    return true;
  };
  const g = scr("Tu historia", "", async () => {
    if (guardando) { guardando.abort(); return stories(); }   // segundo toque: no espera a la red
    const ya = fallo;
    if (await save() || (ya && g === run)) stories();
  }, "‹ Historias");
  paint(`<h2>${esc(h.titulo)}</h2><p class="muted" lang="en">${esc(h.pregunta_en)}</p>
    ${!lista && h.falta?.length ? `<div class="rc-ctx"><b>Para completarla, responde</b><ul class="ul">${h.falta.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>` : ""}
    ${previo ? RECUPERADO : ""}${vacios.map(campo).join("")}
    ${llenos.length ? `<details class="prefs prep-mas" ${previo ? "open" : ""}><summary>${lista ? "Corregir los datos" : "Ver o corregir lo que ya está"}</summary><div class="stack">${llenos.map(campo).join("")}</div></details>` : ""}
    <div id="hErr"></div>
    <button class="primary wide" id="hPr">Contarla en inglés</button>
    <p class="muted small">Lo que escribas se guarda solo.${lista ? "" : " También puedes contarla ahora y completar los datos después."}</p>`);
  for (const [k] of CAMPOS) document.getElementById("h-" + k).oninput = () => { const n = leer(); anotar(clave, igual(n) ? null : n); };
  on("hPr", async () => { if (!guardando && await save()) practice(deHistoriaQ(i), { desde: "historias", historia: i }); });
}

/* ---------------- simulacro e informe ---------------- */
const preguntasSim = () => { const qs = preguntas(); return [...qs.filter((q) => q.tipo === "cargo").slice(0, 3), qs.find((q) => q.id === "u6"), qs.find((q) => q.id === "u3")].filter(Boolean); };
function simulacro() {
  const a = P.row.analisis || {}, lista = preguntasSim();
  const reqs = (a.requisitos || []).slice(0, 6).map((r) => r.requisito_es).join("; ");
  const cargo = P.row.cargo || "the position", empresa = P.row.empresa || "the company";
  const persona = `You are Morgan Reed, the hiring manager for the position of ${cargo} at ${empresa}, conducting a real job interview in English. You are polite, professional and hard to impress.
What the job needs (notes in Spanish, never read them aloud): ${reqs}
What you know about the candidate: ${a.candidato_en || "only what they tell you"}
Interview plan. The candidate already heard "Tell me about yourself". Then ask these questions one at a time, in this order: ${lista.map((q, i) => `(${i + 1}) ${q.en}`).join(" ")}
After each answer you may ask ONE short follow-up if it was vague, asking for a specific example or number. Never give feedback, praise or coaching during the interview. When all the questions are done, thank the candidate, say what happens next in one sentence and end the interview.`;
  Sala.startScene({ id: "simulacro", prep: true, returnTo: { kind: "prep" }, title: SIM, name: "Morgan Reed", who: "Gerente de contratación", desc: `Entrevista de trabajo para ${cargo}: responder con hechos concretos, acciones propias y resultados medibles.`, persona: persona.slice(0, 3900), open: `Hi, thanks for making the time. I'm Morgan Reed, the hiring manager for this role. Let's get started. Tell me about yourself.`, voice: "en-US-AndrewMultilingualNeural" });
}
// El simulacro queda guardado en este equipo hasta que llegue su informe: sin señal o si iOS cierra la app no se pierde.
const PENDIENTE = "simPendiente";
// Atado a la carpeta en que se hizo: solo se ofrece en ella (antes su puntaje caía en la carpeta que estuviera activa)
const pendiente = () => {
  const p = Sala.store.get(PENDIENTE, null);
  if (!(p && Array.isArray(p.hist) && Date.now() - Date.parse(p.fecha) < 7 * 864e5)) return null;
  return !p.iniciado || !P.row?.iniciado || Date.parse(p.iniciado) === Date.parse(P.row.iniciado) ? p : null;
};
function guardarSim(hist) {
  P.hist = hist;
  if (hist && hist.filter((t) => t.role === "user").length >= 3) Sala.store.set(PENDIENTE, { hist, fecha: new Date().toISOString(), iniciado: P.row?.iniciado || null });
}
async function afterSim() {
  const pend = pendiente(), carpeta = P.hist ? P.row?.iniciado : (pend?.iniciado || P.row?.iniciado);
  const hist = P.hist || pend?.hist; P.hist = null;
  if (!hist || hist.filter((t) => t.role === "user").length < 3) return open();
  const g = scr("Informe del simulacro", "", open, BACK);
  paint(`<p class="muted">Revisando cómo te vendiste en cada respuesta…</p>`);
  try {
    const r = await Sala.fnFetch("entrevista", { modo: "informe", turnos: hist, iniciado: carpeta });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw j;
    Sala.store.set(PENDIENTE, null);
    if (g !== run) return;
    report(j.informe, j.puntaje);
  } catch (j) {
    if (j?.error === "carpeta_cambio") return carpetaCambio();   // el simulacro sigue guardado y se ofrece en su carpeta
    if (g !== run) return;
    paint(fallaHTML(j) + `<p class="muted small">Tu simulacro quedó guardado en este teléfono. Puedes pedir el informe ahora o más tarde desde tu carpeta.</p>
      <button class="primary wide" id="iRetry">Pedir el informe otra vez</button><button class="ghost wide" id="iBack">Volver a tu carpeta</button>`);
    on("iRetry", () => { P.hist = hist; afterSim(); });
    on("iBack", open);
  }
}
// Morgan parafrasea: la pregunta del informe se empareja con la del simulacro que tenga en ella al menos el 60 % de sus palabras con sentido
const VACIAS = new Set("a an and the of to in on at for with by is are was were be been do does did have has had can could will would should you your yours me my i we us our it its this that these those what which who how why when where tell about describe please so ok okay thanks just one time".split(" "));
const palabrasDe = (s) => new Set((String(s).toLowerCase().match(/[a-z0-9]+/g) || []).filter((w) => !VACIAS.has(w)));
function emparejar(en) {
  const dicho = palabrasDe(en);
  const r = [preguntas().find((q) => q.id === "u1"), ...preguntasSim()].filter(Boolean)
    .map((q) => { const w = [...palabrasDe(q.en)]; return { q, p: w.length ? w.filter((x) => dicho.has(x)).length / w.length : 0 }; }).sort((x, y) => y.p - x.p)[0];
  return r?.p >= 0.6 ? r.q : null;
}
function report(v, puntaje) {
  const claves = [["hecho", "hecho concreto"], ["accion", "lo que tú hiciste"], ["resultado", "resultado con número"], ["relacion", "relación con el cargo"]];
  const filas = (v.respuestas || []).map((a) => ({ a, q: emparejar(a.pregunta_en), pts: claves.reduce((n, [k]) => n + ({ si: 25, parcial: 10 }[a[k]] || 0), 0) }));
  const peor = (l) => l.reduce((x, y) => (!x || y.pts < x.pts ? y : x), null);
  const floja = peor(filas.filter((f) => f.q)) || peor(filas), sig = pendientes(preguntas(), respuestas)[0];
  const ir = floja?.q ? ["Practicar la más floja", floja.q] : sig ? ["Practicar lo que sigue", sig] : null;
  const falta = (a) => {
    const no = claves.filter(([k]) => a[k] !== "si" && a[k] !== "parcial").map(([, l]) => l), medias = claves.filter(([k]) => a[k] === "parcial").map(([, l]) => l);
    return [no.length && `Te falta: ${no.join(", ")}`, medias.length && `A medias: ${medias.join(", ")}`].filter(Boolean).join(" · ") || "✓ Cumple los 4 criterios";
  };
  paint(`<div class="prep-ix"><b>${puntaje}</b><span><strong>Cómo te vendiste</strong><small>Promedio de tus respuestas, de 0 a 100</small></span></div>
    <div class="rc-ctx"><b>Lo que se repite</b><span>${esc(v.patron_es)}</span></div>
    <div class="reto"><span class="lbl">Arregla primero</span><ul class="ul">${(v.prioridades_es || []).map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>
    <h2>Respuesta por respuesta</h2>
    <div class="list">${filas.map((f, i) => `<div class="li">${f === floja && filas.length > 1 ? `<span class="chip-elegida prep-chip">La más floja</span>` : ""}<span class="meta" lang="en">${esc(f.a.pregunta_en)}</span><span lang="en">${esc(f.a.dijiste)}</span><span class="small"><b>${falta(f.a)}</b></span><span class="small">${esc(f.a.mejora_es)}</span>${f.q ? `<button class="replay" data-pr="${i}">Practicar esta</button>` : ""}</div>`).join("")}</div>
    <div class="el-barra">${ir ? `<button class="primary" id="iIr">${ir[0]}</button>` : ""}<button class="${ir ? "ghost" : "primary"}" id="iDone">Volver a tu carpeta</button></div>`);
  for (const b of document.querySelectorAll("[data-pr]")) b.onclick = () => practice(filas[b.dataset.pr].q, { desde: "informe" });
  on("iIr", () => practice(ir[1], { desde: "informe" }));
  on("iDone", open);
}
/* ---------------- kit para el día de la entrevista ---------------- */
function copiar(id, texto) {
  on(id, async () => { const b = document.getElementById(id); try { await navigator.clipboard.writeText(texto); b.textContent = "Copiado"; } catch { b.textContent = "No se pudo copiar"; } });
}
function kit() {
  scr("Para el día de la entrevista", "", hub, BACK);
  paint(`<div class="tiles one">
    <button class="tile" id="kSal"><span class="ic" aria-hidden="true"><svg><use href="#i-chat"/></svg></span><span><b>Guion de salario</b><small>Qué decir si te preguntan cuánto aspiras</small></span></button>
    <button class="tile" id="kCor"><span class="ic" aria-hidden="true"><svg><use href="#i-send"/></svg></span><span><b>Correo de agradecimiento</b><small>Para enviar después de la entrevista</small></span></button>
  </div>`);
  on("kSal", salario); on("kCor", correo);
}
async function pedirKit(modo, datos, btn, errId, volver) {
  const orig = btn.textContent; btn.disabled = true; btn.textContent = "Preparando…"; const g = run;
  try {
    const r = await Sala.fnFetch("entrevista", { modo, ...datos, iniciado: P.row?.iniciado, level: Sala.level() });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw j;
    if (g !== run) return;
    P.row.analisis = { ...(P.row.analisis || {}), kit: { ...(P.row.analisis?.kit || {}), [modo]: j.resultado } };
    volver(j.resultado);
  } catch (j) { if (j?.error === "carpeta_cambio") return carpetaCambio(); if (g === run) { document.getElementById(errId).innerHTML = fallaHTML(j); btn.disabled = false; btn.textContent = orig; } }
}
function salario() {
  scr("Guion de salario", "", kit, "‹ Volver");
  const prev = P.row.analisis?.kit?.guion_salario;
  paint(`<p class="muted">Los números los pones tú. La app no inventa rangos de mercado: averigua el de tu cargo y tu país antes de la entrevista.</p>
    <label for="sObj">Tu aspiración (ejemplo: USD 3.000 a 3.500 al mes)</label><input id="sObj" maxlength="80">
    <label for="sMin">Lo mínimo que aceptarías (solo lo ves tú)</label><input id="sMin" maxlength="80">
    <div id="sErr"></div>
    <button class="primary wide" id="sGo">${prev ? "Preparar de nuevo" : "Preparar mi guion"}</button>
    ${prev ? guionHTML(prev) : ""}`);
  on("sGo", () => pedirKit("guion_salario", { objetivo: $("#sObj").value.trim(), minimo: $("#sMin").value.trim() }, $("#sGo"), "sErr", () => salario()));
  wireGuion(prev);
}
const LINEAS = [["primera_en", "Si te preguntan cuánto aspiras"], ["insisten_en", "Si insisten en un número"], ["baja_en", "Si la oferta es más baja"], ["tiempo_en", "Para pedir tiempo y pensarlo"]];
const guionHTML = (s) => LINEAS.map(([k, l], i) => `<div class="rc-ctx"><b>${l}</b><span class="en">${marks(s[k])}</span><button class="replay" id="sL${i}">Escuchar</button></div>`).join("") + `<div class="rc-ctx"><b>Antes de usarlo</b><ul class="ul">${(s.notas_es || []).map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`;
function wireGuion(s) { if (!s) return; LINEAS.forEach(([k], i) => on("sL" + i, () => E()._say(String(s[k]).replace(/\[[^\]]*\]/g, "...")))); }
function correo() {
  scr("Correo de agradecimiento", "", kit, "‹ Volver");
  const prev = P.row.analisis?.kit?.correo_gracias;
  paint(`<label for="cNom">Nombre de quien te entrevistó</label><input id="cNom" maxlength="80">
    <label for="cTem">Algo específico que hablaron (en español o inglés)</label><textarea id="cTem" rows="3" maxlength="500" placeholder="Ej.: el reto de abrir el mercado de Perú"></textarea>
    <div id="cErr"></div>
    <button class="primary wide" id="cGo">${prev ? "Escribirlo de nuevo" : "Escribir mi correo"}</button>
    ${prev ? `<div class="rc-ctx"><b>Asunto</b><span class="en">${marks(prev.asunto_en)}</span></div><div class="rc-ctx"><b>Correo</b><span class="en" style="white-space:pre-wrap">${marks(prev.cuerpo_en)}</span><button class="replay" id="cCopy">Copiar</button></div>${(prev.notas_es || []).length ? `<p class="muted small">${esc(prev.notas_es.join(" "))}</p>` : ""}` : ""}`);
  on("cGo", () => pedirKit("correo_gracias", { entrevistador: $("#cNom").value.trim(), tema: $("#cTem").value.trim() }, $("#cGo"), "cErr", () => { anotar("correo", null); correo(); }));
  recordar("cTem", "correo");
  if (prev) copiar("cCopy", `${prev.asunto_en}\n\n${prev.cuerpo_en}`);
}
function avance() {
  scr("Tu avance", "", hub, BACK);
  const vent = P.intentos.filter((x) => x.tipo === "simulacro"), ix = indice(), n = vecesEnVoz();
  const ing = P.sims.map((s) => s.evaluacion?.puntaje).filter((x) => x != null);
  const par = (a) => (a.length > 1 ? `${a[0]} → ${a[a.length - 1]}` : a.length ? String(a[0]) : "Sin datos");
  paint(`<div class="prep-ix"><b>${ix.total}</b><span><strong>${esc(etapa(ix.total))}</strong><small>Índice de preparación de 0 a 100</small></span></div>
    <p class="muted small">El índice mide lo que ensayaste aquí: preguntas con 75 o más (${ix.pPreg} de 30), historias completas (${ix.pHist} de 20) y último simulacro (${ix.pSim} de 50). No predice la decisión de la empresa.${paseEstado().agotado ? " Sin conversaciones en tu pase, la parte de los simulacros ya no sube." : ""}</p>
    ${n ? `<p class="small"><b>Ensayaste en voz alta ${n} ${n === 1 ? "respuesta" : "respuestas"}</b>, contando las de tus simulacros.</p>` : ""}
    ${tableroHTML()}
    <h2>Tus simulacros${vent.length ? `: ${vent.length}` : ""}</h2>
    <div class="kpis"><div><small>Cómo te vendes</small><b>${par(vent.map((x) => x.puntaje))}</b></div><div><small>Inglés y objetivo</small><b>${par(ing)}</b></div></div>
    ${historias().some((h, i) => deHistoria(i).length) ? `<h2>Historia por historia</h2><div class="list">${historias().map((h, i) => ({ h, r: deHistoria(i) })).filter((x) => x.r.length).map(({ h, r }) => `<div class="li"><span>${esc(h.titulo)}</span><span class="meta">${r.length} ${r.length === 1 ? "intento" : "intentos"} · ${r.length > 1 ? `primero ${r[0].puntaje} · último ${r[r.length - 1].puntaje}` : `puntaje ${r[0].puntaje}`}</span></div>`).join("")}</div>` : ""}
    <button class="ghost wide" id="aQs">Ver el puntaje de cada pregunta</button>`);
  on("aQs", questions);
}

const iniciar = () => { const b = $("#prepBtn"); if (b) b.onclick = open; };
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar); else iniciar();
// Historias «con cambios por guardar»: cerrar sesión las borra, así que antes se avisa
const sinSubir = () => Object.keys(Sala.store.get(BORRADOR, null)?.escrito || {}).filter((k) => k.startsWith("h|")).length;
window.Prep = { open, afterSim, setHist: guardarSim, start, siguiente, responder, recordar, anotar, cerrar, sinSubir };
})();
