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
MODEL_PATH = BASE_DIR / "modelo" / "conversor.h5"

ALLOWED_STATIC_FILES = {
    "/": BASE_DIR / "index.html",
    "/index.html": BASE_DIR / "index.html",
    "/styles.css": BASE_DIR / "styles.css",
    "/app.js": BASE_DIR / "app.js",
    "/assets/ugb-logo-pos.png": BASE_DIR / "assets" / "ugb-logo-pos.png",
    "/assets/ugb-logo-neg.png": BASE_DIR / "assets" / "ugb-logo-neg.png",
}

MODEL_LOCK = threading.Lock()
MODEL = None


def load_converter_model() -> tf.keras.Model:
    """Load the trained Keras HDF5 model for inference."""
    if not MODEL_PATH.exists():
        raise FileNotFoundError(f"No se encontró el modelo en: {MODEL_PATH}")
    return tf.keras.models.load_model(str(MODEL_PATH), compile=False)


def predict_fahrenheit(celsius: float) -> float:
    """Run thread-safe inference on the loaded Keras model."""
    entrada = np.array([[celsius]], dtype=np.float32)
    with MODEL_LOCK:
        prediccion = MODEL.predict(entrada, verbose=0)
    return float(prediccion[0][0])


class ConversorHTTPHandler(BaseHTTPRequestHandler):
    """Native Python HTTP request handler serving static assets and JSON API."""

    server_version = "ConversorPythonNativo/1.0"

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
        mime_type, _ = mimetypes.guess_type(str(file_path))
        if mime_type is None:
            mime_type = "application/octet-stream"
        if mime_type.startswith("text/") or mime_type == "application/javascript":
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
            self._send_json(
                HTTPStatus.OK,
                {
                    "status": "ok",
                    "modelo": MODEL_PATH.name,
                    "listo": MODEL is not None,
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

        if not isinstance(data, dict) or "celsius" not in data:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": "Debe enviar el campo numérico 'celsius'."},
            )
            return

        raw_celsius = data["celsius"]
        if isinstance(raw_celsius, bool):
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": "El valor de 'celsius' debe ser un número real."},
            )
            return

        try:
            celsius = float(raw_celsius)
        except (TypeError, ValueError):
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": "El valor de 'celsius' debe ser numérico."},
            )
            return

        if not math.isfinite(celsius):
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": "El valor de 'celsius' debe ser un número finito."},
            )
            return

        try:
            fahrenheit = predict_fahrenheit(celsius)
        except Exception as exc:
            self._send_json(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                {"error": f"Error al ejecutar la predicción del modelo: {exc}"},
            )
            return

        formula_exacta = celsius * 1.8 + 32.0
        self._send_json(
            HTTPStatus.OK,
            {
                "celsius": celsius,
                "fahrenheit": round(fahrenheit, 4),
                "fahrenheit_redondeado": round(fahrenheit, 2),
                "formula_exacta": round(formula_exacta, 4),
                "modelo": MODEL_PATH.name,
            },
        )


def main() -> None:
    global MODEL

    port = int(os.environ.get("PORT", "8000"))
    if len(sys.argv) > 1:
        try:
            port = int(sys.argv[1])
        except ValueError:
            print(f"Puerto inválido '{sys.argv[1]}', usando 8000.", file=sys.stderr)

    print(f"Cargando modelo desde {MODEL_PATH}...")
    MODEL = load_converter_model()
    print("Modelo cargado correctamente.")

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
