import json
import math
import mimetypes
import os
import sys
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

# Reduce noisy TensorFlow logs before importing tensorflow
os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "2")
os.environ.setdefault("TF_ENABLE_ONEDNN_OPTS", "0")

import numpy as np
import tensorflow as tf

BASE_DIR = Path(__file__).resolve().parent
MODEL_DIR = BASE_DIR / "modelo"

MODEL_FILES = {
    "fahrenheit": MODEL_DIR / "conversor.h5",
    "kelvin": MODEL_DIR / "modelo_celsius_a_kelvin.h5",
}

SCALE_ALIASES = {
    "c": "celsius",
    "celsius": "celsius",
    "celcius": "celsius",
    "f": "fahrenheit",
    "fahrenheit": "fahrenheit",
    "farenheit": "fahrenheit",
    "farenheits": "fahrenheit",
    "k": "kelvin",
    "kelvin": "kelvin",
}

SCALE_SYMBOLS = {
    "celsius": "°C",
    "fahrenheit": "°F",
    "kelvin": "K",
}

EXPLICIT_MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".png": "image/png",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
}

ALLOWED_STATIC_FILES = {
    "/": BASE_DIR / "index.html",
    "/index.html": BASE_DIR / "index.html",
    "/styles.css": BASE_DIR / "styles.css",
    "/app.js": BASE_DIR / "app.js",
    "/assets/ugb-logo-pos.png": BASE_DIR / "assets" / "ugb-logo-pos.png",
    "/assets/ugb-logo-neg.png": BASE_DIR / "assets" / "ugb-logo-neg.png",
    "/assets/vendor/bootstrap.min.css": BASE_DIR / "assets" / "vendor" / "bootstrap.min.css",
    "/assets/vendor/bootstrap-icons.min.css": BASE_DIR / "assets" / "vendor" / "bootstrap-icons.min.css",
    "/assets/vendor/fonts/bootstrap-icons.woff2": BASE_DIR / "assets" / "vendor" / "fonts" / "bootstrap-icons.woff2",
    "/assets/vendor/fonts/bootstrap-icons.woff": BASE_DIR / "assets" / "vendor" / "fonts" / "bootstrap-icons.woff",
}

MODEL_LOCK = threading.Lock()
MODELS: dict[str, dict] = {}


def load_models() -> dict[str, dict]:
    """Load both trained Keras HDF5 models and cache their linear weights for inverse routing."""
    loaded = {}
    for key, path in MODEL_FILES.items():
        if not path.exists():
            raise FileNotFoundError(f"No se encontró el modelo en: {path}")
        model = tf.keras.models.load_model(str(path), compile=False)
        weights = model.layers[0].get_weights()
        weight = float(weights[0][0][0])
        bias = float(weights[1][0])
        loaded[key] = {
            "model": model,
            "filename": path.name,
            "weight": weight,
            "bias": bias,
        }
    return loaded


def predict_from_celsius(target_scale: str, celsius: float) -> float:
    """Run thread-safe Keras inference from Celsius to the target scale ('fahrenheit' or 'kelvin')."""
    entry = MODELS[target_scale]
    entrada = np.array([[celsius]], dtype=np.float32)
    with MODEL_LOCK:
        prediccion = entry["model"].predict(entrada, verbose=0)
    return float(prediccion[0][0])


def invert_to_celsius(source_scale: str, value: float) -> float:
    """Invert a trained linear Keras model (y = w*x + b -> x = (y - b) / w) to obtain Celsius."""
    entry = MODELS[source_scale]
    return (value - entry["bias"]) / entry["weight"]


def exact_to_celsius(scale: str, value: float) -> float:
    if scale == "celsius":
        return value
    if scale == "fahrenheit":
        return (value - 32.0) / 1.8
    return value - 273.15


def exact_from_celsius(scale: str, celsius: float) -> float:
    if scale == "celsius":
        return celsius
    if scale == "fahrenheit":
        return celsius * 1.8 + 32.0
    return celsius + 273.15


def convert_temperature(value: float, origin: str, destination: str) -> dict:
    """Convert between any pair of Celsius, Fahrenheit, and Kelvin using the trained .h5 models."""
    celsius_exact = exact_to_celsius(origin, value)
    formula_exact = exact_from_celsius(destination, celsius_exact)

    if origin == destination:
        return {
            "resultado": value,
            "modelos_usados": [],
            "estrategia": "Misma escala seleccionada (valor directo sin inferencia)",
            "celsius_equivalente": celsius_exact,
            "formula_exacta": formula_exact,
        }

    modelos_usados = []
    pasos = []

    if origin == "celsius":
        celsius_intermedio = value
    else:
        celsius_intermedio = invert_to_celsius(origin, value)
        model_name = MODELS[origin]["filename"]
        modelos_usados.append(model_name)
        pasos.append(f"Inversa de {model_name} ({SCALE_SYMBOLS[origin]} → °C)")

    if destination == "celsius":
        resultado = celsius_intermedio
    else:
        resultado = predict_from_celsius(destination, celsius_intermedio)
        model_name = MODELS[destination]["filename"]
        modelos_usados.append(model_name)
        pasos.append(f"Inferencia {model_name} (°C → {SCALE_SYMBOLS[destination]})")

    return {
        "resultado": resultado,
        "modelos_usados": modelos_usados,
        "estrategia": " + ".join(pasos),
        "celsius_equivalente": celsius_exact,
        "formula_exacta": formula_exact,
    }


def normalize_scale(raw_scale: object, field_name: str) -> str:
    if not isinstance(raw_scale, str):
        raise ValueError(f"El campo '{field_name}' debe ser texto (celsius, fahrenheit o kelvin).")
    normalized = SCALE_ALIASES.get(raw_scale.strip().lower())
    if normalized is None:
        raise ValueError(
            f"Escala inválida en '{field_name}': '{raw_scale}'. Use 'celsius', 'fahrenheit' o 'kelvin'."
        )
    return normalized


class ConversorHTTPHandler(BaseHTTPRequestHandler):
    """Native Python HTTP request handler serving static assets and multi-model JSON API."""

    server_version = "ConversorPythonNativo/2.0"

    def _send_cors_headers(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _send_json(self, status: HTTPStatus, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status.value)
        self._send_cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _serve_static(self, file_path: Path) -> None:
        if not file_path.is_file():
            self._send_json(
                HTTPStatus.NOT_FOUND,
                {"error": f"Archivo no encontrado: {file_path.name}"},
            )
            return

        content = file_path.read_bytes()
        mime_type = EXPLICIT_MIME_TYPES.get(file_path.suffix.lower())
        if mime_type is None:
            mime_type, _ = mimetypes.guess_type(str(file_path))
            if mime_type is None:
                mime_type = "application/octet-stream"
            elif mime_type.startswith("text/") or mime_type == "application/javascript":
                mime_type = f"{mime_type}; charset=utf-8"

        self.send_response(HTTPStatus.OK.value)
        self.send_header("Content-Type", mime_type)
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def do_OPTIONS(self) -> None:
        self.send_response(HTTPStatus.NO_CONTENT.value)
        self._send_cors_headers()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:
        path = urlparse(self.path).path

        if path == "/api/health":
            loaded_info = {
                key: {"archivo": info["filename"], "listo": True}
                for key, info in MODELS.items()
            }
            self._send_json(
                HTTPStatus.OK,
                {
                    "status": "ok",
                    "modelos": loaded_info,
                    "listo": len(MODELS) == len(MODEL_FILES),
                },
            )
            return

        static_file = ALLOWED_STATIC_FILES.get(path)
        if static_file is not None:
            self._serve_static(static_file)
            return

        self._send_json(
            HTTPStatus.NOT_FOUND,
            {"error": "Ruta no encontrada."},
        )

    def do_POST(self) -> None:
        path = urlparse(self.path).path
        if path != "/api/convertir":
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Endpoint no encontrado."})
            return

        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Content-Length inválido."})
            return

        if content_length <= 0 or content_length > 10_000:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": "El cuerpo de la solicitud está vacío o excede el límite permitido."},
            )
            return

        raw_body = self.rfile.read(content_length)
        try:
            data = json.loads(raw_body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": "JSON inválido en el cuerpo de la solicitud."},
            )
            return

        if not isinstance(data, dict):
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": "El cuerpo JSON debe ser un objeto."},
            )
            return

        # Soporta formato nuevo {valor, origen, destino} y formato previo {celsius}
        if "valor" in data:
            raw_value = data["valor"]
            field_label = "valor"
            raw_origin = data.get("origen", "celsius")
            raw_destination = data.get("destino", "fahrenheit")
        elif "celsius" in data:
            raw_value = data["celsius"]
            field_label = "celsius"
            raw_origin = "celsius"
            raw_destination = data.get("destino", "fahrenheit")
        else:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": "Debe enviar el campo numérico 'valor' (o 'celsius')."},
            )
            return

        if isinstance(raw_value, bool):
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": f"El valor de '{field_label}' debe ser un número real."},
            )
            return

        try:
            valor = float(raw_value)
        except (TypeError, ValueError):
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": f"El valor de '{field_label}' debe ser numérico."},
            )
            return

        if not math.isfinite(valor):
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": f"El valor de '{field_label}' debe ser un número finito."},
            )
            return

        try:
            origin = normalize_scale(raw_origin, "origen")
            destination = normalize_scale(raw_destination, "destino")
        except ValueError as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        try:
            conversion = convert_temperature(valor, origin, destination)
        except Exception as exc:
            self._send_json(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                {"error": f"Error al ejecutar la predicción del modelo: {exc}"},
            )
            return

        resultado = conversion["resultado"]
        formula_exacta = conversion["formula_exacta"]
        modelos_usados = conversion["modelos_usados"]

        response_payload = {
            "valor_entrada": valor,
            "origen": origin,
            "destino": destination,
            "simbolo_origen": SCALE_SYMBOLS[origin],
            "simbolo_destino": SCALE_SYMBOLS[destination],
            "resultado": round(resultado, 4),
            "resultado_redondeado": round(resultado, 2),
            "formula_exacta": round(formula_exacta, 4),
            "celsius_equivalente": round(conversion["celsius_equivalente"], 4),
            "modelos_usados": modelos_usados,
            "modelo": " + ".join(modelos_usados) if modelos_usados else "Directo",
            "estrategia": conversion["estrategia"],
        }

        if origin == "celsius" and destination == "fahrenheit":
            response_payload["celsius"] = valor
            response_payload["fahrenheit"] = round(resultado, 4)
            response_payload["fahrenheit_redondeado"] = round(resultado, 2)

        self._send_json(HTTPStatus.OK, response_payload)


def main() -> None:
    global MODELS

    port = int(os.environ.get("PORT", "8000"))
    if len(sys.argv) > 1:
        try:
            port = int(sys.argv[1])
        except ValueError:
            print(f"Puerto inválido '{sys.argv[1]}', usando 8000.", file=sys.stderr)

    print("Cargando modelos desde:", MODEL_DIR)
    MODELS = load_models()
    for key, info in MODELS.items():
        print(f"  - {key}: {info['filename']} (w={info['weight']:.6f}, b={info['bias']:.6f})")

    server = ThreadingHTTPServer(("127.0.0.1", port), ConversorHTTPHandler)
    print(f"Servidor Python nativo escuchando en http://127.0.0.1:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nDeteniendo servidor...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
