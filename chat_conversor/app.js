(() => {
  "use strict";

  // Si la página se sirve desde el servidor Python nativo usa el mismo origen;
  // si se abre como archivo local o desde otro puerto (ej. Live Server), apunta a 127.0.0.1:8000.
  const API_BASE =
    window.location.protocol === "file:" ||
    (window.location.port && window.location.port !== "8000")
      ? "http://127.0.0.1:8000"
      : "";

  const form = document.getElementById("converter-form");
  const celsiusInput = document.getElementById("celsius-input");
  const convertBtn = document.getElementById("convert-btn");
  const btnLabel = convertBtn.querySelector(".btn-label");
  const btnLoading = convertBtn.querySelector(".btn-loading");
  const serverStatus = document.getElementById("server-status");

  const errorAlert = document.getElementById("error-alert");
  const errorMessage = document.getElementById("error-message");

  const resultPanel = document.getElementById("result-panel");
  const resultFahrenheit = document.getElementById("result-fahrenheit");
  const resultCelsius = document.getElementById("result-celsius");
  const resultExact = document.getElementById("result-exact");
  const resultDiff = document.getElementById("result-diff");
  const tempBadge = document.getElementById("temp-badge");
  const thermalProgress = document.getElementById("thermal-progress");

  const presetButtons = document.querySelectorAll(".preset-btn");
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
        setStatus("online", `Modelo ${data.modelo} listo`);
      } else {
        setStatus("offline", "Modelo no cargado");
      }
    } catch {
      setStatus("offline", "Servidor desconectado");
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
        badgeClass: "text-bg-success",
        barClass: "bg-success",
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
    const celsius = Number(data.celsius);
    const fahrenheit = Number(data.fahrenheit);
    const exact = Number(data.formula_exacta);
    const diff = Math.abs(fahrenheit - exact);

    resultFahrenheit.textContent = `${fahrenheit.toFixed(2)} °F`;
    resultCelsius.textContent = `${celsius.toFixed(2)} °C`;
    resultExact.textContent = `${exact.toFixed(2)} °F`;
    resultDiff.textContent = `±${diff.toFixed(4)} °F`;

    const category = getThermalCategory(celsius);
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

    // Normaliza un rango visual de -50 °C a 150 °C
    const percent = Math.max(5, Math.min(100, ((celsius + 50) / 200) * 100));
    thermalProgress.className = `progress-bar ${category.barClass}`;
    thermalProgress.style.width = `${percent.toFixed(1)}%`;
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

      const tdCelsius = document.createElement("td");
      tdCelsius.className = "fw-semibold";
      tdCelsius.textContent = `${item.celsius.toFixed(2)} °C`;

      const tdPred = document.createElement("td");
      tdPred.className = "text-primary fw-bold";
      tdPred.textContent = `${item.fahrenheit.toFixed(2)} °F`;

      const tdExact = document.createElement("td");
      tdExact.className = "text-end text-muted small";
      tdExact.textContent = `${item.formula_exacta.toFixed(2)} °F`;

      tr.appendChild(tdCelsius);
      tr.appendChild(tdPred);
      tr.appendChild(tdExact);
      historyBody.appendChild(tr);
    }
  }

  async function convertTemperature(rawValue) {
    hideError();

    const parsed = Number(rawValue);
    if (rawValue === "" || !Number.isFinite(parsed)) {
      showError("Por favor, ingresa un número válido en grados Celsius.");
      celsiusInput.focus();
      return;
    }

    setLoading(true);
    try {
      const response = await fetch(`${API_BASE}/api/convertir`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ celsius: parsed }),
      });

      const payload = await response.json();
      if (!response.ok) {
        throw new Error(payload.error || "No se pudo realizar la conversión.");
      }

      renderResult(payload);
      setStatus("online", `Modelo ${payload.modelo} listo`);

      historyItems.unshift({
        celsius: Number(payload.celsius),
        fahrenheit: Number(payload.fahrenheit),
        formula_exacta: Number(payload.formula_exacta),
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
    convertTemperature(celsiusInput.value.trim());
  });

  presetButtons.forEach((button) => {
    button.addEventListener("click", () => {
      const value = button.getAttribute("data-celsius") || "";
      celsiusInput.value = value;
      convertTemperature(value);
    });
  });

  clearHistoryBtn.addEventListener("click", () => {
    historyItems.length = 0;
    renderHistory();
  });

  checkHealth();
})();
