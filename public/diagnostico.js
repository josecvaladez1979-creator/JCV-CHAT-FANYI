(() => {
  "use strict";

  const out = document.getElementById("out");
  let installEvent = false;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    installEvent = true;
  });

  function section(title) {
    const h = document.createElement("h2");
    h.textContent = title;
    out.appendChild(h);
    const ul = document.createElement("ul");
    out.appendChild(ul);
    return ul;
  }

  // ok: true = bien, false = mal, null = solo informa
  function add(ul, ok, title, detail) {
    const li = document.createElement("li");
    li.className = ok === true ? "ok" : ok === false ? "bad" : "";
    const b = document.createElement("strong");
    b.textContent = (ok === true ? "✅ " : ok === false ? "❌ " : "ℹ️ ") + title;
    li.appendChild(b);
    if (detail) {
      const d = document.createElement("div");
      d.className = "detail";
      d.textContent = detail;
      li.appendChild(d);
    }
    ul.appendChild(li);
  }

  // Un archivo que FALTA no da error: el sitio responde con su página principal (texto/html).
  // Por eso se revisa el TIPO de archivo, no solo que haya respuesta.
  async function probe(path, expectedType) {
    try {
      const res = await fetch(path, { cache: "no-store" });
      const type = (res.headers.get("content-type") || "sin tipo").split(";")[0];
      const ok = res.ok && type.includes(expectedType);
      return { ok, status: res.status, type };
    } catch (e) {
      return { ok: false, status: 0, type: "sin respuesta" };
    }
  }

  function imageSize(path) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img.naturalWidth + "x" + img.naturalHeight);
      img.onerror = () => resolve(null);
      img.src = path + "?d=" + Date.now();
    });
  }

  async function run() {
    out.textContent = "";

    // ---------- Archivos ----------
    const files = section("Archivos de la aplicación");
    const manifest = await probe("/manifest.json", "json");
    add(files, manifest.ok, "manifest.json", `respuesta ${manifest.status}, tipo ${manifest.type}`);

    let icons = [];
    if (manifest.ok) {
      try {
        const data = await (await fetch("/manifest.json", { cache: "no-store" })).json();
        icons = Array.isArray(data.icons) ? data.icons : [];
        add(files, null, "Nombre en el manifest", `${data.name || "(sin nombre)"} · fondo ${data.background_color || "?"}`);
      } catch (e) {
        add(files, false, "El manifest no se puede leer", "El archivo no es un JSON válido.");
      }
    }

    for (const icon of icons) {
      const r = await probe(icon.src, "image/");
      const size = r.ok ? await imageSize(icon.src) : null;
      add(
        files,
        r.ok && size !== null,
        "Ícono " + icon.src,
        r.ok ? `tamaño real ${size} (el manifest dice ${icon.sizes})` : `NO SE ENCUENTRA: respuesta ${r.status}, tipo ${r.type}. Falta subir este archivo a la carpeta public.`
      );
    }
    if (manifest.ok && icons.length === 0) add(files, false, "El manifest no lista íconos", "Sin íconos no se puede instalar.");

    for (const [path, type] of [["/sw.js", "javascript"], ["/mark.png", "image/png"], ["/splash.jpg", "image/jpeg"]]) {
      const r = await probe(path, type);
      add(files, r.ok, path, r.ok ? `bien (${r.type})` : `NO SE ENCUENTRA: respuesta ${r.status}, tipo ${r.type}`);
    }

    // ---------- Instalación ----------
    const inst = section("Instalación");
    const standalone = window.matchMedia && window.matchMedia("(display-mode: standalone)").matches;
    add(inst, null, "Abierta desde su ícono instalado", standalone ? "Sí" : "No (estás en el navegador)");
    let reg = null;
    try { reg = navigator.serviceWorker ? await navigator.serviceWorker.getRegistration() : null; } catch (e) { /* nada */ }
    add(inst, reg ? true : false, "Servicio de avisos registrado", reg ? "Sí" : "No: el archivo sw.js no se registró.");
    await new Promise((r) => setTimeout(r, 1500));
    add(inst, installEvent ? true : null, "El navegador ofrece instalar", installEvent ? "Sí: la página es instalable." : "No ofreció instalar (si ya está instalada es normal; si no, revisa los íconos de arriba).");

    // ---------- Avisos ----------
    const push = section("Avisos con la aplicación cerrada");
    add(push, "PushManager" in window, "El navegador admite avisos push", "PushManager" in window ? "Sí" : "No");
    add(push, null, "Permiso de avisos", "Notification" in window ? Notification.permission : "no disponible");
    try {
      const r2 = reg ? await reg.pushManager.getSubscription() : null;
      add(push, null, "Este aparato está suscrito", r2 ? "Sí" : "No");
    } catch (e) { /* nada */ }

    let token = null;
    try { token = localStorage.getItem("jcv_token"); } catch (e) { /* nada */ }
    if (!token) {
      add(push, null, "Servidor de avisos", "Para revisarlo, inicia sesión en la aplicación y vuelve aquí.");
    } else {
      try {
        const ask = (t) => fetch("/api/push/public-key", { headers: { Authorization: "Bearer " + t }, cache: "no-store" });
        let res = await ask(token);
        if (res.status === 401) {
          // El token de acceso dura 15 minutos: se renueva con la sesión guardada, como hace la aplicación.
          try {
            const renewed = await fetch("/api/auth/refresh", { method: "POST", credentials: "include" });
            const data = await renewed.json().catch(() => ({}));
            const fresh = data.accessToken || data.token;
            if (renewed.ok && fresh) {
              try { localStorage.setItem("jcv_token", fresh); } catch (e) { /* nada */ }
              res = await ask(fresh);
            }
          } catch (e) { /* se muestra el 401 */ }
        }
        const body = await res.json().catch(() => ({}));
        add(push, res.ok, "El servidor tiene los avisos listos", res.ok ? "Sí" : `No (respuesta ${res.status}). ${body.error || ""}`);
      } catch (e) {
        add(push, false, "El servidor tiene los avisos listos", "No respondió.");
      }
    }

    // ---------- Servidor ----------
    const srv = section("Servidor");
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      const body = await res.json().catch(() => ({}));
      add(srv, res.ok, "Estado del servidor", JSON.stringify(body));
    } catch (e) {
      add(srv, false, "Estado del servidor", "No respondió.");
    }
    add(srv, null, "Dirección", location.origin);
  }

  document.getElementById("again").addEventListener("click", run);
  run();
})();
