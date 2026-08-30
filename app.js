// ─── Geofence Alarm — app.js ───────────────────────────────────────────────

(function () {
  "use strict";

  // ── DOM refs ──────────────────────────────────────────────
  const searchInput    = document.getElementById("search-input");
  const searchBtn      = document.getElementById("search-btn");
  const suggestionsList = document.getElementById("suggestions-list");
  const destInfo       = document.getElementById("dest-info");
  const radiusSelect   = document.getElementById("radius-select");
  const soundSelect    = document.getElementById("sound-select");
  const previewSoundBtn = document.getElementById("preview-sound-btn");
  const distSection    = document.getElementById("distance-section");
  const distText       = document.getElementById("distance-text");
  const progressBar    = document.getElementById("progress-bar");
  const progressLabel  = document.getElementById("progress-label");
  const activateBtn    = document.getElementById("activate-btn");
  const deactivateBtn  = document.getElementById("deactivate-btn");
  const statusEl       = document.getElementById("status");
  const alarmOverlay   = document.getElementById("alarm-overlay");
  const dismissBtn     = document.getElementById("dismiss-btn");

  // ── State ─────────────────────────────────────────────────
  let destination = null;       // { lat, lng }
  let watchId     = null;
  let alarmFiring = false;
  let isPreviewing = false;
  let previewTimeout = null;
  let initialDistance = null;    // distance when tracking started (for progress)

  // Audio Context & Active Nodes
  let audioCtx = null;
  let activeAudioNodes = [];
  let soundLoopTimer = null;

  // ── Leaflet map ───────────────────────────────────────────
  const map = L.map("map", { zoomControl: true }).setView([40.4168, -3.7038], 13);

  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap contributors",
  }).addTo(map);

  // Markers & circle
  let destMarker   = null;
  let radiusCircle = null;
  let userMarker   = null;

  // Custom icons
  const destIcon = L.divIcon({
    className: "",
    html: '<div style="font-size:28px;filter:drop-shadow(0 2px 4px rgba(0,0,0,.5))">📍</div>',
    iconSize: [28, 28],
    iconAnchor: [14, 28],
  });

  const userIcon = L.divIcon({
    className: "",
    html: '<div style="width:16px;height:16px;background:#3b82f6;border:3px solid #fff;border-radius:50%;box-shadow:0 0 8px rgba(59,130,246,.6)"></div>',
    iconSize: [16, 16],
    iconAnchor: [8, 8],
  });

  // ── Helpers ───────────────────────────────────────────────

  /** Haversine distance in metres */
  function haversine(lat1, lon1, lat2, lon2) {
    const R = 6_371_000; // Earth radius in metres
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function formatDist(m) {
    if (m >= 1000) return (m / 1000).toFixed(2) + " km";
    return Math.round(m) + " m";
  }

  function getRadius() {
    return parseInt(radiusSelect.value, 10);
  }

  function getSelectedSound() {
    return soundSelect ? soundSelect.value : "chime";
  }

  // ── Set destination ───────────────────────────────────────

  function setDestination(lat, lng, label) {
    destination = { lat, lng };

    // Marker
    if (destMarker) map.removeLayer(destMarker);
    destMarker = L.marker([lat, lng], { icon: destIcon }).addTo(map);

    // Circle
    drawRadiusCircle();

    destInfo.textContent = label || `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    activateBtn.disabled = false;
    statusEl.textContent = "Destino fijado. Pulsa «Activar Alarma».";
    map.setView([lat, lng], 15);
  }

  function drawRadiusCircle() {
    if (!destination) return;
    if (radiusCircle) map.removeLayer(radiusCircle);
    radiusCircle = L.circle([destination.lat, destination.lng], {
      radius: getRadius(),
      color: "#3b82f6",
      fillColor: "#3b82f6",
      fillOpacity: 0.12,
      weight: 2,
      dashArray: "6 4",
    }).addTo(map);
  }

  // ── Map click ─────────────────────────────────────────────
  map.on("click", function (e) {
    if (watchId !== null) return; // no cambiar destino mientras rastrea
    setDestination(e.latlng.lat, e.latlng.lng);
  });

  // ── Radius change ─────────────────────────────────────────
  radiusSelect.addEventListener("change", drawRadiusCircle);

  // ── Sugerencias en tiempo real (Autocompletado con Debounce) ──
  let debounceTimer = null;
  let searchAbortController = null;

  function hideSuggestions() {
    if (suggestionsList) {
      suggestionsList.classList.add("hidden");
      suggestionsList.innerHTML = "";
    }
  }

  async function fetchSuggestions(query) {
    if (query.length < 3) {
      hideSuggestions();
      return;
    }

    if (searchAbortController) {
      searchAbortController.abort();
    }
    searchAbortController = new AbortController();

    if (suggestionsList) {
      suggestionsList.innerHTML = `<li class="suggestion-status">Buscando coincidencias…</li>`;
      suggestionsList.classList.remove("hidden");
    }

    try {
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=5&addressdetails=1&q=${encodeURIComponent(query)}`;
      const res = await fetch(url, { signal: searchAbortController.signal });
      const data = await res.json();

      if (!suggestionsList) return;

      if (!data || data.length === 0) {
        suggestionsList.innerHTML = `<li class="suggestion-status">No se encontraron resultados</li>`;
        return;
      }

      suggestionsList.innerHTML = "";
      data.forEach((item) => {
        const li = document.createElement("li");
        li.className = "suggestion-item";

        // Formatear nombre principal y descripción secundaria
        const parts = item.display_name.split(",");
        const mainTitle = parts[0].trim();
        const subTitle = parts.slice(1).join(",").trim() || item.display_name;

        li.innerHTML = `
          <span class="suggestion-icon">📍</span>
          <div class="suggestion-text">
            <span class="suggestion-main">${escapeHtml(mainTitle)}</span>
            <span class="suggestion-sub">${escapeHtml(subTitle)}</span>
          </div>
        `;

        li.addEventListener("click", () => {
          selectSuggestion(item);
        });

        suggestionsList.appendChild(li);
      });
      suggestionsList.classList.remove("hidden");
    } catch (err) {
      if (err.name === "AbortError") return;
      if (suggestionsList) {
        suggestionsList.innerHTML = `<li class="suggestion-status">Error al cargar sugerencias</li>`;
      }
    }
  }

  function selectSuggestion(item) {
    const lat = parseFloat(item.lat);
    const lon = parseFloat(item.lon);
    searchInput.value = item.display_name;
    hideSuggestions();
    setDestination(lat, lon, item.display_name);
  }

  function escapeHtml(str) {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  // Evento input con Debounce de 300 ms
  searchInput.addEventListener("input", (e) => {
    const q = e.target.value.trim();
    clearTimeout(debounceTimer);

    if (q.length < 3) {
      hideSuggestions();
      return;
    }

    debounceTimer = setTimeout(() => {
      fetchSuggestions(q);
    }, 300);
  });

  // Mostrar sugerencias al enfocar si ya hay texto
  searchInput.addEventListener("focus", () => {
    const q = searchInput.value.trim();
    if (q.length >= 3 && suggestionsList.children.length > 0) {
      suggestionsList.classList.remove("hidden");
    }
  });

  // Teclado: Escape cierra sugerencias, Enter busca directamente
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      hideSuggestions();
    } else if (e.key === "Enter") {
      hideSuggestions();
      searchAddress();
    }
  });

  // Cerrar sugerencias al hacer clic fuera del buscador
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".search-container")) {
      hideSuggestions();
    }
  });

  // Búsqueda manual tradicional (botón 🔍 o Enter)
  async function searchAddress() {
    const q = searchInput.value.trim();
    if (!q) return;
    hideSuggestions();
    statusEl.textContent = "Buscando dirección…";
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`
      );
      const data = await res.json();
      if (data.length === 0) {
        statusEl.textContent = "No se encontró la dirección.";
        return;
      }
      const { lat, lon, display_name } = data[0];
      setDestination(parseFloat(lat), parseFloat(lon), display_name);
    } catch (err) {
      statusEl.textContent = "Error al buscar: " + err.message;
    }
  }

  searchBtn.addEventListener("click", () => {
    hideSuggestions();
    searchAddress();
  });

  // ── Tracking (watchPosition) ──────────────────────────────

  function startTracking() {
    if (!destination) return;
    stopPreview(); // Detener vista previa de sonido si estaba sonando

    if (!("geolocation" in navigator)) {
      statusEl.textContent = "Tu navegador no soporta geolocalización.";
      return;
    }

    initialDistance = null;
    distSection.style.display = "flex";
    activateBtn.style.display = "none";
    deactivateBtn.style.display = "block";
    statusEl.textContent = "NapTrack: Rastreando tu posición en tiempo real…";

    watchId = navigator.geolocation.watchPosition(
      onPosition,
      (err) => {
        statusEl.textContent = "Error de geolocalización: " + err.message;
      },
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 15000 }
    );
  }

  function stopTracking() {
    if (watchId !== null) {
      navigator.geolocation.clearWatch(watchId);
      watchId = null;
    }
    stopAlarm();
    distSection.style.display = "none";
    activateBtn.style.display = "block";
    deactivateBtn.style.display = "none";
    statusEl.textContent = destination
      ? "Alarma desactivada. Puedes reactivar cuando desees."
      : "Selecciona un destino para comenzar.";
    initialDistance = null;
  }

  function onPosition(pos) {
    const { latitude: lat, longitude: lng } = pos.coords;

    // User marker
    if (userMarker) {
      userMarker.setLatLng([lat, lng]);
    } else {
      userMarker = L.marker([lat, lng], { icon: userIcon }).addTo(map);
    }

    // Distance
    const dist = haversine(lat, lng, destination.lat, destination.lng);
    if (initialDistance === null) initialDistance = dist;

    distText.textContent = formatDist(dist);

    // Progress (100 % = inside radius)
    const radius = getRadius();
    const effectiveDist = Math.max(0, dist - radius);
    const effectiveInitial = Math.max(1, initialDistance - radius);
    const pct = Math.min(100, Math.max(0, ((effectiveInitial - effectiveDist) / effectiveInitial) * 100));
    progressBar.style.width = pct.toFixed(1) + "%";
    progressLabel.textContent = pct.toFixed(0) + " %";

    // Color feedback
    if (dist <= radius) {
      progressBar.style.background = "var(--success)";
    } else if (dist <= radius * 2) {
      progressBar.style.background = "linear-gradient(90deg, var(--accent), #facc15)";
    } else {
      progressBar.style.background = "linear-gradient(90deg, var(--accent), var(--success))";
    }

    statusEl.textContent = `Distancia: ${formatDist(dist)} | Radio: ${radius} m`;

    // Alarm trigger
    if (dist <= radius && !alarmFiring) {
      fireAlarm();
    }
  }

  activateBtn.addEventListener("click", startTracking);
  deactivateBtn.addEventListener("click", stopTracking);

  // ── Web Audio API — Tonos Armónicos Ascendentes ─────────────

  function getAudioContext() {
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (audioCtx.state === "suspended") {
      audioCtx.resume();
    }
    return audioCtx;
  }

  /** Detener todos los nodos de audio activos inmediatamente */
  function stopAllAudio() {
    if (soundLoopTimer) {
      clearInterval(soundLoopTimer);
      soundLoopTimer = null;
    }
    activeAudioNodes.forEach((node) => {
      try {
        if (typeof node.stop === "function") node.stop();
        if (typeof node.disconnect === "function") node.disconnect();
      } catch (_) {}
    });
    activeAudioNodes = [];
  }

  /**
   * Generador de tonos armónicos progresivos
   */
  function playTonePattern(type) {
    const ctx = getAudioContext();
    const now = ctx.currentTime;

    if (type === "chime") {
      // 1. Chime Melódico: Arpegio ascendente Do-Mi-Sol-Do mayor con caída suave
      // Notas: C5 (523.25 Hz), E5 (659.25 Hz), G5 (783.99 Hz), C6 (1046.50 Hz)
      const notes = [523.25, 659.25, 783.99, 1046.50];
      notes.forEach((freq, idx) => {
        const noteTime = now + idx * 0.22;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, noteTime);

        // Envolvente suave y resonante (ataque rápido, decaimiento exponencial)
        gain.gain.setValueAtTime(0.0001, noteTime);
        gain.gain.exponentialRampToValueAtTime(0.35, noteTime + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.0001, noteTime + 0.85);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start(noteTime);
        osc.stop(noteTime + 0.9);

        activeAudioNodes.push(osc, gain);
      });
      return 1500; // Intervalo de repetición en ms

    } else if (type === "pulse") {
      // 2. Pulso Progresivo: Tonos digitales suaves escalando en frecuencia
      // Notas: D4 (293.66 Hz), F#4 (369.99 Hz), A4 (440 Hz), B4 (493.88 Hz), D5 (587.33 Hz), F#5 (739.99 Hz)
      const freqs = [293.66, 369.99, 440.00, 493.88, 587.33, 739.99];
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(2200, now);
      filter.connect(ctx.destination);
      activeAudioNodes.push(filter);

      freqs.forEach((freq, idx) => {
        const noteTime = now + idx * 0.14;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = "triangle";
        osc.frequency.setValueAtTime(freq, noteTime);

        // Pulso progresivo con suave aumento de volumen
        const targetVol = 0.15 + (idx * 0.03);
        gain.gain.setValueAtTime(0.0001, noteTime);
        gain.gain.linearRampToValueAtTime(targetVol, noteTime + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, noteTime + 0.28);

        osc.connect(gain);
        gain.connect(filter);

        osc.start(noteTime);
        osc.stop(noteTime + 0.3);

        activeAudioNodes.push(osc, gain);
      });
      return 1400; // Intervalo de repetición en ms

    } else if (type === "zen") {
      // 3. Campana Zen: Armónicos ricos (432Hz fundamental + sobretonos) con tenue barrido
      const fundamental = 432;
      const harmonics = [
        { mult: 1, gain: 0.30, decay: 1.8 },
        { mult: 2.02, gain: 0.16, decay: 1.5 },
        { mult: 3.01, gain: 0.08, decay: 1.2 },
        { mult: 4.15, gain: 0.04, decay: 0.9 },
      ];

      harmonics.forEach(({ mult, gain: peakGain, decay }) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = "sine";
        const startFreq = fundamental * mult;
        osc.frequency.setValueAtTime(startFreq, now);
        // Tenue barrido armónico ascendente
        osc.frequency.exponentialRampToValueAtTime(startFreq * 1.05, now + decay);

        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(peakGain, now + 0.04);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + decay);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start(now);
        osc.stop(now + decay + 0.05);

        activeAudioNodes.push(osc, gain);
      });
      return 2200; // Intervalo de repetición en ms
    }

    return 1500;
  }

  // ── Alarma y Silenciar ─────────────────────────────────────

  function fireAlarm() {
    if (alarmFiring) return;
    alarmFiring = true;
    stopPreview();

    // Mostrar overlay de alerta visual
    alarmOverlay.classList.remove("hidden");

    // Iniciar bucle de reproducción del tono seleccionado
    const soundType = getSelectedSound();
    const intervalMs = playTonePattern(soundType);

    soundLoopTimer = setInterval(() => {
      if (alarmFiring) {
        playTonePattern(soundType);
      }
    }, intervalMs);
  }

  function stopAlarm() {
    alarmFiring = false;
    alarmOverlay.classList.add("hidden");
    stopAllAudio();
  }

  /**
   * Botón 'Silenciar y Cerrar':
   * 1. Detiene el audio inmediatamente.
   * 2. Desactiva y cancela el rastreo de posición para no volver a dispararse.
   */
  dismissBtn.addEventListener("click", () => {
    stopAlarm();
    stopTracking();
    statusEl.textContent = "¡Has llegado! Alarma silenciada y rastreo finalizado.";
  });

  // ── Probar Sonido (Muestra de 3 segundos) ─────────────────

  function stopPreview() {
    if (!isPreviewing) return;
    isPreviewing = false;
    if (previewTimeout) {
      clearTimeout(previewTimeout);
      previewTimeout = null;
    }
    stopAllAudio();
    if (previewSoundBtn) {
      previewSoundBtn.textContent = "▶ Probar";
      previewSoundBtn.classList.remove("playing");
    }
  }

  function startPreview() {
    if (alarmFiring) return;
    stopAllAudio();
    isPreviewing = true;

    if (previewSoundBtn) {
      previewSoundBtn.textContent = "⏹ Detener";
      previewSoundBtn.classList.add("playing");
    }

    const soundType = getSelectedSound();
    const intervalMs = playTonePattern(soundType);

    // Si el patrón dura menos de 3s, repetir dentro del tiempo de muestra
    soundLoopTimer = setInterval(() => {
      if (isPreviewing) {
        playTonePattern(soundType);
      }
    }, intervalMs);

    // Detener automáticamente a los 3 segundos
    previewTimeout = setTimeout(() => {
      stopPreview();
    }, 3000);
  }

  if (previewSoundBtn) {
    previewSoundBtn.addEventListener("click", () => {
      if (isPreviewing) {
        stopPreview();
      } else {
        startPreview();
      }
    });
  }

  if (soundSelect) {
    soundSelect.addEventListener("change", () => {
      if (isPreviewing) {
        stopPreview();
        startPreview();
      }
    });
  }

  // ── Registro del Service Worker (PWA) ─────────────────────
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker
        .register("./sw.js")
        .then((reg) => {
          console.log("[PWA] Service Worker registrado exitosamente con scope:", reg.scope);
        })
        .catch((err) => {
          console.warn("[PWA] Error al registrar el Service Worker:", err);
        });
    });
  }

  // ── API pública ───────────────────────────────────────────
  window.GeofenceApp = {
    getDestination: () => destination,
    getRadius: () => getRadius(),
    simulatePosition: (lat, lng) => {
      if (!destination) return false;
      distSection.style.display = "flex";
      activateBtn.style.display = "none";
      deactivateBtn.style.display = "block";
      onPosition({ coords: { latitude: lat, longitude: lng } });
      return true;
    },
    resetInitialDistance: () => {
      initialDistance = null;
    },
    stopTracking: () => stopTracking(),
    getMap: () => map,
  };
})();

