@echo off
rem Keeps the loopback bridge alive while no MCP client is running.
rem The extension reconnects to it automatically; MCP clients become followers.
start "korsan-mcp-daemon" /min node "%~dp0..\mcp\server.mjs" --daemon
