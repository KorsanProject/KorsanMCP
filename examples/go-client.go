// Minimal KorsanMCP stdio client in dependency-free Go (stdlib only).
//
//	go run examples/go-client.go
//
// Adjust the server args for your install (installed launcher or repo path).
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
)

func main() {
	cmd := exec.Command("node", "mcp/server.mjs")
	stdin, err := cmd.StdinPipe()
	if err != nil {
		panic(err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		panic(err)
	}
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		panic(err)
	}
	defer func() {
		stdin.Close()
		cmd.Wait()
	}()

	encoder := json.NewEncoder(stdin)
	reader := bufio.NewReader(stdout)
	send := func(id int, method string, params any) map[string]any {
		msg := map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params}
		if err := encoder.Encode(msg); err != nil {
			panic(err)
		}
		for {
			line, err := reader.ReadString('\n')
			if err != nil {
				panic(err)
			}
			var reply map[string]any
			if err := json.Unmarshal([]byte(line), &reply); err != nil {
				continue
			}
			if reply["id"] == float64(id) {
				return reply
			}
		}
	}

	send(1, "initialize", map[string]any{"protocolVersion": "2025-06-18"})
	_ = encoder.Encode(map[string]any{"jsonrpc": "2.0", "method": "notifications/initialized"})

	reply := send(2, "tools/call", map[string]any{
		"name": "korsan_web",
		"arguments": map[string]any{
			"prompt":   "What is the capital of France? One short sentence.",
			"provider": "brave",
		},
	})
	raw, _ := json.MarshalIndent(reply["result"], "", "  ")
	fmt.Println(string(raw))
}
