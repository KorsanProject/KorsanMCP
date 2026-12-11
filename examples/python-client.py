#!/usr/bin/env python3
"""Minimal KorsanMCP stdio client in pure stdlib Python.

Spawns the server, performs initialize + tools/call, prints the result.
No third-party packages required. Adjust SERVER_CMD for your install
(installed launcher path or: node /path/to/mcp/server.mjs).
"""
import json
import subprocess
import sys

SERVER_CMD = ["node", "mcp/server.mjs"]  # run from the repo root, or use the installed launcher


def main() -> int:
    proc = subprocess.Popen(
        SERVER_CMD,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )

    def send(message: dict) -> dict:
        proc.stdin.write(json.dumps(message) + "\n")
        proc.stdin.flush()
        while True:
            line = proc.stdout.readline()
            if not line:
                raise RuntimeError("server closed stdout")
            reply = json.loads(line)
            if reply.get("id") == message.get("id"):
                return reply

    send({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}})
    proc.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}) + "\n")
    proc.stdin.flush()

    reply = send({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/call",
        "params": {
            "name": "korsan_web",
            "arguments": {"prompt": "What is the capital of France? One short sentence.", "provider": "brave"},
        },
    })
    result = reply.get("result") or {}
    structured = result.get("structuredContent") or {}
    print(structured.get("answer") or "(no answer)")
    print("sources:", [c.get("url") for c in structured.get("citations", [])][:3])
    proc.stdin.close()
    proc.wait(timeout=10)
    return 0


if __name__ == "__main__":
    sys.exit(main())
