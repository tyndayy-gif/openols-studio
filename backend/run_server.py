"""Standalone PyInstaller entry point for OpenOLS Studio FastAPI + NumPy Core."""

from __future__ import annotations

import argparse
import io
import multiprocessing
import sys

# Under PyInstaller --noconsole (Windows GUI subsystem), sys.stdout and sys.stderr are None,
# which causes uvicorn's logging formatter (.isatty()) to raise AttributeError unless redirected.
if sys.stdout is None:
    sys.stdout = io.StringIO()
if sys.stderr is None:
    sys.stderr = io.StringIO()

import uvicorn  # noqa: E402
from openols.main import app  # noqa: E402


def main() -> None:
    multiprocessing.freeze_support()
    parser = argparse.ArgumentParser(description="OpenOLS Studio Core Engine")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=18765)
    args = parser.parse_args()
    uvicorn.run(app, host=args.host, port=args.port, log_config=None)


if __name__ == "__main__":
    main()
