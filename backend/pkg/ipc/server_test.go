package ipc

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func testConnection(t *testing.T, server *Server) (net.Conn, *json.Decoder) {
	t.Helper()
	return testConnectionWithBudget(t, server, maxPendingRequestBytes)
}

func testConnectionWithBudget(t *testing.T, server *Server, byteLimit int) (net.Conn, *json.Decoder) {
	t.Helper()
	client, peer := net.Pipe()
	done := make(chan struct{})
	go func() {
		defer close(done)
		server.handleConnWithBudget(peer, byteLimit)
	}()
	t.Cleanup(func() {
		client.Close()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Error("connection handler did not stop")
		}
	})
	if err := client.SetDeadline(time.Now().Add(3 * time.Second)); err != nil {
		t.Fatal(err)
	}
	return client, json.NewDecoder(bufio.NewReader(client))
}

func sendRequest(t *testing.T, conn net.Conn, id int, method string) {
	t.Helper()
	if err := json.NewEncoder(conn).Encode(map[string]any{"id": id, "method": method}); err != nil {
		t.Fatal(err)
	}
}

func readResponse(t *testing.T, decoder *json.Decoder) Response {
	t.Helper()
	var response Response
	if err := decoder.Decode(&response); err != nil {
		t.Fatal(err)
	}
	return response
}

func TestSlowServiceDoesNotBlockControl(t *testing.T) {
	server := NewServer("")
	started := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	defer unblock()
	server.Register(&Service{Name: "weather", Methods: map[string]HandlerFunc{
		"get": func(json.RawMessage) (any, error) {
			close(started)
			<-release
			return "weather", nil
		},
	}})
	server.Register(&Service{Name: "compositor", Methods: map[string]HandlerFunc{
		"dispatch": func(json.RawMessage) (any, error) { return "switched", nil },
	}})
	conn, decoder := testConnection(t, server)
	sendRequest(t, conn, 1, "weather.get")
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("slow handler did not start")
	}
	sendRequest(t, conn, 2, "compositor.dispatch")
	response := readResponse(t, decoder)
	if string(response.ID) != "2" || response.Error != "" {
		t.Fatalf("control request must finish before weather is released: %+v", response)
	}
	unblock()
	if response := readResponse(t, decoder); string(response.ID) != "1" || response.Error != "" {
		t.Fatalf("unexpected weather response: %+v", response)
	}
}

func TestServiceRequestsKeepOrder(t *testing.T) {
	server := NewServer("")
	release := make(chan struct{})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	defer unblock()
	server.Register(&Service{Name: "compositor", Methods: map[string]HandlerFunc{
		"first": func(json.RawMessage) (any, error) {
			<-release
			return "first", nil
		},
		"second": func(json.RawMessage) (any, error) { return "second", nil },
	}})
	conn, decoder := testConnection(t, server)
	sendRequest(t, conn, 1, "compositor.first")
	// Writing asynchronously also lets the original serial implementation be tested.
	written := make(chan error, 1)
	go func() {
		written <- json.NewEncoder(conn).Encode(map[string]any{"id": 2, "method": "compositor.second"})
	}()
	unblock()
	for _, id := range []string{"1", "2"} {
		response := readResponse(t, decoder)
		if string(response.ID) != id || response.Error != "" {
			t.Fatalf("expected response %s, got %+v", id, response)
		}
	}
	if err := <-written; err != nil {
		t.Fatal(err)
	}
}

// A saturated slow service must not stop the connection reader or other lanes.
func TestFullServiceQueueDoesNotBlockControl(t *testing.T) {
	server := NewServer("")
	started := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	defer unblock()
	server.Register(&Service{Name: "slow", Methods: map[string]HandlerFunc{
		"get": func(json.RawMessage) (any, error) {
			select {
			case <-started:
			default:
				close(started)
			}
			<-release
			return true, nil
		},
	}})
	server.Register(&Service{Name: "control", Methods: map[string]HandlerFunc{
		"run": func(json.RawMessage) (any, error) { return true, nil },
	}})
	conn, decoder := testConnectionWithBudget(t, server, 2048)
	sendRequest(t, conn, 1, "slow.get")
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("slow handler did not start")
	}
	for id := 2; id <= 66; id++ {
		sendRequest(t, conn, id, "slow.get")
	}
	response := readResponse(t, decoder)
	if string(response.ID) != "66" || response.Error != "service request queue full: slow" {
		t.Fatalf("expected explicit overload response, got %+v", response)
	}
	// Rejected queue entries must refund their byte reservation; otherwise
	// repeated overload would exhaust the shared budget and block control.
	for id := 100; id < 300; id++ {
		sendRequest(t, conn, id, "slow.get")
		response := readResponse(t, decoder)
		if string(response.ID) != fmt.Sprint(id) || response.Error != "service request queue full: slow" {
			t.Fatalf("queue rejection leaked byte budget: %+v", response)
		}
	}
	sendRequest(t, conn, 67, "control.run")
	if response := readResponse(t, decoder); string(response.ID) != "67" || response.Error != "" {
		t.Fatalf("full queue blocked control: %+v", response)
	}
	unblock()
	for id := 1; id <= 65; id++ {
		response := readResponse(t, decoder)
		if string(response.ID) != fmt.Sprint(id) || response.Error != "" {
			t.Fatalf("expected ordered response %d, got %+v", id, response)
		}
	}
}

func TestConcurrentServiceResponsesRemainValidJSON(t *testing.T) {
	server := NewServer("")
	for i := 0; i < 8; i++ {
		server.Register(&Service{Name: fmt.Sprintf("service%d", i), Methods: map[string]HandlerFunc{
			"get": func(json.RawMessage) (any, error) { return strings.Repeat("payload", 2048), nil },
		}})
	}
	conn, decoder := testConnection(t, server)
	written := make(chan error, 1)
	go func() {
		encoder := json.NewEncoder(conn)
		for id := 1; id <= 128; id++ {
			if err := encoder.Encode(map[string]any{"id": id, "method": fmt.Sprintf("service%d.get", id%8)}); err != nil {
				written <- err
				return
			}
		}
		written <- nil
	}()
	seen := make(map[string]bool)
	for i := 0; i < 128; i++ {
		response := readResponse(t, decoder)
		id := string(response.ID)
		if seen[id] || response.Error != "" || len(response.Result) != 14338 {
			t.Fatalf("duplicate, corrupted or failed response: id=%s error=%s bytes=%d", id, response.Error, len(response.Result))
		}
		seen[id] = true
	}
	if err := <-written; err != nil {
		t.Fatal(err)
	}
}

func TestCloseWriteDrainsAcceptedRequests(t *testing.T) {
	server := NewServer(filepath.Join(t.TempDir(), "ipc.sock"))
	started := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	defer unblock()
	server.Register(&Service{Name: "control", Methods: map[string]HandlerFunc{
		"run": func(json.RawMessage) (any, error) {
			select {
			case <-started:
			default:
				close(started)
			}
			<-release
			return true, nil
		},
	}})
	if err := server.Listen(); err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	served := make(chan error, 1)
	go func() { served <- server.Serve() }()
	t.Cleanup(func() { <-served })
	conn, err := net.DialUnix("unix", nil, &net.UnixAddr{Name: server.SocketPath(), Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err := conn.SetDeadline(time.Now().Add(3 * time.Second)); err != nil {
		t.Fatal(err)
	}
	sendRequest(t, conn, 1, "control.run")
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("handler did not start")
	}
	sendRequest(t, conn, 2, "control.run")
	if err := conn.CloseWrite(); err != nil {
		t.Fatal(err)
	}
	unblock()
	decoder := json.NewDecoder(conn)
	for _, id := range []string{"1", "2"} {
		if response := readResponse(t, decoder); string(response.ID) != id || response.Error != "" {
			t.Fatalf("lost accepted request %s: %+v", id, response)
		}
	}
	var extra Response
	if err := decoder.Decode(&extra); err != io.EOF {
		t.Fatalf("expected EOF after responses, got %v", err)
	}
}

func TestConnectionRequestByteBudget(t *testing.T) {
	server := NewServer("")
	started := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	defer unblock()
	server.Register(&Service{Name: "slow", Methods: map[string]HandlerFunc{
		"get": func(json.RawMessage) (any, error) {
			select {
			case <-started:
			default:
				close(started)
			}
			<-release
			return true, nil
		},
	}})
	server.Register(&Service{Name: "control", Methods: map[string]HandlerFunc{
		"run": func(json.RawMessage) (any, error) { return true, nil },
	}})
	conn, decoder := testConnectionWithBudget(t, server, 512)
	send := func(id int, method string, payload int) {
		t.Helper()
		if err := json.NewEncoder(conn).Encode(map[string]any{
			"id": id, "method": method, "params": strings.Repeat("x", payload),
		}); err != nil {
			t.Fatal(err)
		}
	}
	check := func(id int, wantError string) {
		t.Helper()
		response := readResponse(t, decoder)
		if string(response.ID) != fmt.Sprint(id) || response.Error != wantError {
			t.Fatalf("expected id=%d error=%q, got %+v", id, wantError, response)
		}
	}

	send(1, "slow.get", 170)
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("slow handler did not start")
	}
	send(2, "slow.get", 170)
	// Both the executing request and the queued request consume the budget.
	send(3, "slow.get", 170)
	check(3, "connection request byte budget exceeded")
	// The budget is shared across services, not allocated separately per lane.
	send(4, "control.run", 170)
	check(4, "connection request byte budget exceeded")
	// A rejected request must not consume budget or prevent smaller commands.
	sendRequest(t, conn, 5, "control.run")
	check(5, "")
	unblock()
	check(1, "")
	check(2, "")
	// Completion releases capacity for another payload of the same size.
	send(6, "control.run", 170)
	check(6, "")
	// A single request larger than the budget is rejected without a handler call.
	send(7, "control.run", 600)
	check(7, "connection request byte budget exceeded")
	sendRequest(t, conn, 8, "control.run")
	check(8, "")
}
