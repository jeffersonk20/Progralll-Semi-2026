(() => {
  "use strict";

  const API_BASE =
    window.location.protocol === "file:" ||
    (window.location.port && window.location.port !== "8000")
      ? "http://127.0.0.1:8000"
      : "";

  const SCALES = {
    celsius: {
      label: "grados Celsius",
      symbol: "°C",
      placeholder: "Ej: 100, 37, 0, -40",
      presets: [
        { value: -40, text: "-40 °C" },
        { value: 0, text: "0 °C (Congelación)" },
        { value: 25, text: "25 °C (Ambiente)" },
        { value: 37, text: "37 °C (Corporal)" },
        { value: 100, text: "100 °C (Ebullición)" },
      ],
    },
    fahrenheit: {
      label: "grados Fahrenheit",
      symbol: "°F",
      placeholder: "Ej: 212, 98.6, 32, -40",
      presets: [
        { value: -40, text: "-40 °F" },
        { value: 32, text: "32 °F (Congelación)" },
        { value: 77, text: "77 °F (Ambiente)" },
        { value: 98.6, text: "98.6 °F (Corporal)" },
        { value: 212, text: "212 °F (Ebullición)" },
      ],
    },
    kelvin: {
      label: "Kelvin",
      symbol: "K",
      placeholder: "Ej: 373.15, 310.15, 273.15, 0",
      presets: [
        { value: 0, text: "0 K (Cero absoluto)" },
        { value: 273.15, text: "273.15 K (Congelación)" },
        { value: 298.15, text: "298.15 K (Ambiente)" },
        { value: 310.15, text: "310.15 K (Corporal)" },
        { value: 373.15, text: "373.15 K (Ebullición)" },
      ],
    },
  };

  const ROUTE_MODEL_LABELS = {
    "celsius->fahrenheit": "conversor.h5 (Inferencia directa °C → °F)",
    "celsius->kelvin": "modelo_celsius_a_kelvin.h5 (Inferencia directa °C → K)",
    "fahrenheit->celsius": "conversor.h5 (Inversa de pesos aprendidos °F → °C)",
    "kelvin->celsius": "modelo_celsius_a_kelvin.h5 (Inversa de pesos aprendidos K → °C)",
    "fahrenheit->kelvin": "conversor.h5 (°F → °C) + modelo_celsius_a_kelvin.h5 (°C → K)",
    "kelvin->fahrenheit": "modelo_celsius_a_kelvin.h5 (K → °C) + conversor.h5 (°C → °F)",
  };

  const form = document.getElementById("converter-form");
  const originSelect = document.getElementById("origin-select");
  const destinationSelect = document.getElementById("destination-select");
  const swapUnitsBtn = document.getElementById("swap-units-btn");
  const selectedModelText = document.getElementById("selected-model-text");
  const headerRouteBadge = document.getElementById("header-route-badge");
  const cardRouteBadge = document.getElementById("card-route-badge");

  const tempInputLabel = document.getElementById("temp-input-label");
  const tempInput = document.getElementById("temp-input");
  const inputUnitTag = document.getElementById("input-unit-tag");
  const presetsContainer = document.getElementById("presets-container");

  const convertBtn = document.getElementById("convert-btn");
  const btnLabel = convertBtn.querySelector(".btn-label");
  const btnLoading = convertBtn.querySelector(".btn-loading");
  const serverStatus = document.getElementById("server-status");

  const errorAlert = document.getElementById("error-alert");
  const errorMessage = document.getElementById("error-message");

  const resultPanel = document.getElementById("result-panel");
  const resultValue = document.getElementById("result-value");
  const resultInput = document.getElementById("result-input");
  const resultExact = document.getElementById("result-exact");
  const resultDiff = document.getElementById("result-diff");
  const resultStrategy = document.getElementById("result-strategy");
  const tempBadge = document.getElementById("temp-badge");
  const thermalProgress = document.getElementById("thermal-progress");

  const historyEmpty = document.getElementById("history-empty");
  const historyTableWrapper = document.getElementById("history-table-wrapper");
  const historyBody = document.getElementById("history-body");
  const clearHistoryBtn = document.getElementById("clear-history-btn");

  const historyItems = [];
  const MAX_HISTORY = 10;

  function setStatus(state, text) {
    serverStatus.classList.remove(
      "text-bg-secondary",
      "text-bg-success",
      "text-bg-danger"
    );

    if (state === "online") {
      serverStatus.classList.add("text-bg-success");
    } else if (state === "offline") {
      serverStatus.classList.add("text-bg-danger");
    } else {
      serverStatus.classList.add("text-bg-secondary");
    }

    const labelSpan = serverStatus.querySelector("span");
    if (labelSpan) {
      labelSpan.textContent = text;
    }
  }

  async function checkHealth() {
    try {
      const response = await fetch(`${API_BASE}/api/health`);
      if (!response.ok) {
        throw new Error("Respuesta no válida del servidor");
      }
      const data = await response.json();
      if (data.listo) {
        const count = data.modelos ? Object.keys(data.modelos).length : 1;
        setStatus("online", `${count} modelos listos`);
      } else {
        setStatus("offline", "Modelos no cargados");
      }
    } catch {
      setStatus("offline", "Servidor desconectado");
    }
  }

  function renderPresets(originScale) {
    const scaleInfo = SCALES[originScale];
    presetsContainer.innerHTML = "";
    for (const preset of scaleInfo.presets) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm ugb-preset-btn preset-btn";
      btn.textContent = preset.text;
      btn.addEventListener("click", () => {
        tempInput.value = String(preset.value);
        convertTemperature(String(preset.value));
      });
      presetsContainer.appendChild(btn);
    }
  }

  function syncScaleUI({ refreshPresets = false } = {}) {
    const origin = originSelect.value;
    const destination = destinationSelect.value;
    const originInfo = SCALES[origin];
    const destInfo = SCALES[destination];

    const routeText = `${originInfo.symbol} → ${destInfo.symbol}`;
    headerRouteBadge.textContent = routeText;
    cardRouteBadge.textContent = routeText;

    tempInputLabel.textContent = `Temperatura en ${originInfo.label} (${originInfo.symbol})`;
    tempInput.placeholder = originInfo.placeholder;
    inputUnitTag.textContent = originInfo.symbol;

    if (origin === destination) {
      selectedModelText.textContent = "Misma escala (valor directo sin modelo)";
    } else {
      selectedModelText.textContent =
        ROUTE_MODEL_LABELS[`${origin}->${destination}`] || "Modelo Keras";
    }

    if (refreshPresets) {
      renderPresets(origin);
    }
  }

  function setLoading(isLoading) {
    convertBtn.disabled = isLoading;
    btnLabel.classList.toggle("d-none", isLoading);
    btnLoading.classList.toggle("d-none", !isLoading);
  }

  function showError(message) {
    errorMessage.textContent = message;
    errorAlert.classList.remove("d-none");
  }

  function hideError() {
    errorAlert.classList.add("d-none");
    errorMessage.textContent = "";
  }

  function getThermalCategory(celsius) {
    if (celsius <= 5) {
      return {
        panelClass: "theme-cold",
        badgeClass: "text-bg-primary",
        barClass: "bg-primary",
        label: "Frío",
      };
    }
    if (celsius <= 24) {
      return {
        panelClass: "theme-mild",
        badgeClass: "text-bg-info",
        barClass: "bg-info",
        label: "Templado",
      };
    }
    if (celsius <= 45) {
      return {
        panelClass: "theme-warm",
        badgeClass: "text-bg-warning",
        barClass: "bg-warning",
        label: "Cálido",
      };
    }
    return {
      panelClass: "theme-hot",
      badgeClass: "text-bg-danger",
      barClass: "bg-danger",
      label: "Caliente",
    };
  }

  function renderResult(data) {
    const inputVal = Number(data.valor_entrada);
    const outputVal = Number(data.resultado);
    const exactVal = Number(data.formula_exacta);
    const celsiusEquiv = Number(data.celsius_equivalente);
    const diff = Math.abs(outputVal - exactVal);

    resultValue.textContent = `${outputVal.toFixed(2)} ${data.simbolo_destino}`;
    resultInput.textContent = `${inputVal.toFixed(2)} ${data.simbolo_origen}`;
    resultExact.textContent = `${exactVal.toFixed(2)} ${data.simbolo_destino}`;
    resultDiff.textContent = `±${diff.toFixed(4)} ${data.simbolo_destino}`;
    resultStrategy.textContent = data.estrategia || data.modelo;

    const category = getThermalCategory(celsiusEquiv);
    resultPanel.classList.remove(
      "d-none",
      "theme-cold",
      "theme-mild",
      "theme-warm",
      "theme-hot"
    );
    resultPanel.classList.add(category.panelClass);

    tempBadge.className = `badge rounded-pill ${category.badgeClass}`;
    tempBadge.textContent = category.label;

    // Normaliza un rango visual de -50 °C a 150 °C usando el equivalente en Celsius
    const percent = Math.max(5, Math.min(100, ((celsiusEquiv + 50) / 200) * 100));
    thermalProgress.className = `progress-bar ${category.barClass}`;
    thermalProgress.style.width = `${percent.toFixed(1)}%`;
  }

  function formatCompactModel(modelosUsados) {
    if (!Array.isArray(modelosUsados) || modelosUsados.length === 0) {
      return "Directo";
    }
    if (modelosUsados.length === 2) {
      return "Ambos (.h5)";
    }
    return modelosUsados[0] === "conversor.h5" ? "conversor.h5" : "kelvin.h5";
  }

  function renderHistory() {
    if (historyItems.length === 0) {
      historyEmpty.classList.remove("d-none");
      historyTableWrapper.classList.add("d-none");
      clearHistoryBtn.classList.add("d-none");
      historyBody.innerHTML = "";
      return;
    }

    historyEmpty.classList.add("d-none");
    historyTableWrapper.classList.remove("d-none");
    clearHistoryBtn.classList.remove("d-none");

    historyBody.innerHTML = "";
    for (const item of historyItems) {
      const tr = document.createElement("tr");

      const tdInput = document.createElement("td");
      tdInput.className = "fw-semibold";
      tdInput.textContent = `${item.valor_entrada.toFixed(2)} ${item.simbolo_origen}`;

      const tdResult = document.createElement("td");
      tdResult.className = "ugb-text-cobalt fw-bold";
      tdResult.textContent = `${item.resultado.toFixed(2)} ${item.simbolo_destino}`;

      const tdModel = document.createElement("td");
      const modelBadge = document.createElement("span");
      modelBadge.className = "badge rounded-pill text-bg-light border text-dark";
      modelBadge.title = item.modelo;
      modelBadge.textContent = formatCompactModel(item.modelos_usados);
      tdModel.appendChild(modelBadge);

      const tdExact = document.createElement("td");
      tdExact.className = "text-end text-muted";
      tdExact.textContent = `${item.formula_exacta.toFixed(2)} ${item.simbolo_destino}`;

      tr.appendChild(tdInput);
      tr.appendChild(tdResult);
      tr.appendChild(tdModel);
      tr.appendChild(tdExact);
      historyBody.appendChild(tr);
    }
  }

  async function convertTemperature(rawValue) {
    hideError();

    const parsed = Number(rawValue);
    const origin = originSelect.value;
    const destination = destinationSelect.value;

    if (rawValue === "" || !Number.isFinite(parsed)) {
      showError(
        `Por favor, ingresa un número válido en ${SCALES[origin].label}.`
      );
      tempInput.focus();
      return;
    }

    setLoading(true);
    try {
      const response = await fetch(`${API_BASE}/api/convertir`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          valor: parsed,
          origen: origin,
          destino: destination,
        }),
      });

      const payload = await response.json();
      if (!response.ok) {
        throw new Error(payload.error || "No se pudo realizar la conversión.");
      }

      renderResult(payload);
      setStatus("online", "2 modelos listos");

      historyItems.unshift({
        valor_entrada: Number(payload.valor_entrada),
        resultado: Number(payload.resultado),
        formula_exacta: Number(payload.formula_exacta),
        simbolo_origen: payload.simbolo_origen,
        simbolo_destino: payload.simbolo_destino,
        modelos_usados: payload.modelos_usados || [],
        modelo: payload.modelo || "Directo",
      });
      if (historyItems.length > MAX_HISTORY) {
        historyItems.pop();
      }
      renderHistory();
    } catch (error) {
      if (error instanceof TypeError) {
        setStatus("offline", "Servidor desconectado");
        showError(
          "No se pudo conectar con el servidor Python. Asegúrate de ejecutar server.py."
        );
      } else {
        showError(error.message);
      }
    } finally {
      setLoading(false);
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    convertTemperature(tempInput.value.trim());
  });

  originSelect.addEventListener("change", () => {
    syncScaleUI({ refreshPresets: true });
    if (tempInput.value.trim() !== "") {
      convertTemperature(tempInput.value.trim());
    }
  });

  destinationSelect.addEventListener("change", () => {
    syncScaleUI({ refreshPresets: false });
    if (tempInput.value.trim() !== "") {
      convertTemperature(tempInput.value.trim());
    }
  });

  swapUnitsBtn.addEventListener("click", () => {
    const currentOrigin = originSelect.value;
    originSelect.value = destinationSelect.value;
    destinationSelect.value = currentOrigin;
    syncScaleUI({ refreshPresets: true });
    if (tempInput.value.trim() !== "") {
      convertTemperature(tempInput.value.trim());
    }
  });

  clearHistoryBtn.addEventListener("click", () => {
    historyItems.length = 0;
    renderHistory();
  });

  syncScaleUI({ refreshPresets: true });
  checkHealth();
})();
