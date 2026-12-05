package ipc

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"sync"
)

// Request is a JSON-RPC like request: {"id":..., "method":"...", "params":{...}}
type Request struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

// Response is a JSON-RPC like response: {"id":..., "result":{...}} or {"id":..., "error":"..."}
type Response struct {
	ID     json.RawMessage `json:"id"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  string          `json:"error,omitempty"`
}

// ServiceEvent is a subscription push: {"service":"...", "data":{...}}
type ServiceEvent struct {
	Service string `json:"service"`
	Data    any    `json:"data"`
}

// HandlerFunc processes a method request and returns the result payload.
type HandlerFunc func(params json.RawMessage) (any, error)

// Service is a set of methods plus an optional subscription stream.
type Service struct {
	Name      string
	Methods   map[string]HandlerFunc
	Subscribe func(sub *Subscriber)
}

// Subscriber is a per-client subscription context.
type Subscriber struct {
	Events chan ServiceEvent
	stop   chan struct{}
	once   sync.Once
}

func (s *Subscriber) Push(event ServiceEvent) {
	select {
	case s.Events <- event:
	default:
	}
}

func (s *Subscriber) Stop() {
	s.once.Do(func() { close(s.stop) })
}

// StopCh exposes the subscriber stop channel for select.
func (s *Subscriber) StopCh() <-chan struct{} { return s.stop }

func (s *Subscriber) Send(service string, data any) {
	s.Push(ServiceEvent{Service: service, Data: data})
}

// Server is a line-delimited JSON server over a Unix socket.
// A connection processes each service's requests in order, independently of
// other services. Responses from different services may arrive out of order;
// clients correlate them by ID. A "subscribe" request transitions the connection
// into a streaming event channel after outstanding requests finish.
type Server struct {
	path     string
	services map[string]*Service
	mu       sync.RWMutex
	listener net.Listener
}

func NewServer(path string) *Server {
	return &Server{
		path:     path,
		services: make(map[string]*Service),
	}
}

func (s *Server) Register(svc *Service) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.services[svc.Name] = svc
}

func (s *Server) SocketPath() string { return s.path }

// Listen binds the Unix socket.
func (s *Server) Listen() error {
	if err := os.Remove(s.path); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("remove stale socket: %w", err)
	}
	ln, err := net.Listen("unix", s.path)
	if err != nil {
		return err
	}
	if err := os.Chmod(s.path, 0o600); err != nil {
		return err
	}
	s.listener = ln
	return nil
}

// Close shuts down the server and removes the socket.
func (s *Server) Close() {
	if s.listener != nil {
		s.listener.Close()
	}
	os.Remove(s.path)
}

// Serve accepts connections until the listener is closed.
func (s *Server) Serve() error {
	for {
		conn, err := s.listener.Accept()
		if err != nil {
			return err
		}
		go s.handleConn(conn)
	}
}

const maxPendingRequestBytes = 64 * 1024 * 1024

type queuedRequest struct {
	request Request
	bytes   int
}

func (s *Server) handleConn(conn net.Conn) {
	s.handleConnWithBudget(conn, maxPendingRequestBytes)
}

func (s *Server) handleConnWithBudget(conn net.Conn, byteLimit int) {
	defer conn.Close()
	scanner := bufio.NewScanner(conn)
	scanner.Buffer(make([]byte, 0, 64*1024), 64*1024*1024)
	writer := bufio.NewWriter(conn)
	var writeMu sync.Mutex
	respond := func(resp Response) {
		writeMu.Lock()
		defer writeMu.Unlock()
		writeMessage(writer, resp)
	}

	// Keep control commands ordered without letting network or disk services
	// block them. Bound each lane rather than spawning a goroutine per request.
	const queueCapacity = 64
	queues := make(map[string]chan queuedRequest)
	// Account for retained request fields across all lanes, including handlers
	// still executing or writing responses. Scanner and response buffers are separate.
	var budgetMu sync.Mutex
	pendingBytes := 0
	reserve := func(size int) bool {
		budgetMu.Lock()
		defer budgetMu.Unlock()
		if size > byteLimit-pendingBytes {
			return false
		}
		pendingBytes += size
		return true
	}
	release := func(size int) {
		budgetMu.Lock()
		pendingBytes -= size
		budgetMu.Unlock()
	}
	done := make(chan struct{})
	defer close(done)
	var workers sync.WaitGroup

	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 {
			continue
		}
		var req Request
		if err := json.Unmarshal(line, &req); err != nil {
			respond(Response{ID: nil, Error: "invalid request JSON"})
			continue
		}
		if req.Method == "subscribe" {
			for _, queue := range queues {
				close(queue)
			}
			workers.Wait()
			s.streamSubscribe(conn, writer, &req)
			return
		}
		if len(req.ID) == 0 {
			continue
		}
		svcName, _ := splitMethod(req.Method)
		s.mu.RLock()
		svc := s.services[svcName]
		s.mu.RUnlock()
		if svcName == "" || svc == nil {
			s.handleOne(respond, &req)
			continue
		}
		size := cap(req.ID) + len(req.Method) + cap(req.Params)
		if !reserve(size) {
			respond(Response{ID: req.ID, Error: "connection request byte budget exceeded"})
			continue
		}
		queue := queues[svcName]
		if queue == nil {
			queue = make(chan queuedRequest, queueCapacity)
			queues[svcName] = queue
			workers.Add(1)
			go func(queue <-chan queuedRequest) {
				defer workers.Done()
				for {
					select {
					case <-done:
						return
					default:
					}
					select {
					case <-done:
						return
					case req, ok := <-queue:
						if !ok {
							return
						}
						s.handleOne(respond, &req.request)
						size := req.bytes
						req = queuedRequest{}
						release(size)
					}
				}
			}(queue)
		}
		select {
		case queue <- queuedRequest{request: req, bytes: size}:
		default:
			release(size)
			respond(Response{ID: req.ID, Error: fmt.Sprintf("service request queue full: %s", svcName)})
		}
	}
	if scanner.Err() == nil {
		// EOF may be CloseWrite: the client can still be reading responses.
		// Finish accepted requests before closing our side of the connection.
		for _, queue := range queues {
			close(queue)
		}
		workers.Wait()
	}
}

func writeMessage(w *bufio.Writer, resp Response) {
	data, err := json.Marshal(resp)
	if err != nil {
		return
	}
	w.Write(append(data, '\n'))
	w.Flush()
}

// handleOne processes a single request and writes its response.
func (s *Server) handleOne(respond func(Response), req *Request) {
	if len(req.ID) == 0 {
		return
	}
	svcName, method := splitMethod(req.Method)
	if svcName == "" {
		respond(Response{ID: req.ID, Error: fmt.Sprintf("unknown method: %s", req.Method)})
		return
	}
	s.mu.RLock()
	svc := s.services[svcName]
	s.mu.RUnlock()
	if svc == nil {
		respond(Response{ID: req.ID, Error: fmt.Sprintf("unknown service: %s", svcName)})
		return
	}
	hdl, ok := svc.Methods[method]
	if !ok {
		respond(Response{ID: req.ID, Error: fmt.Sprintf("unknown method: %s", req.Method)})
		return
	}

	result, err := hdl(req.Params)
	if err != nil {
		respond(Response{ID: req.ID, Error: err.Error()})
		return
	}
	var raw json.RawMessage
	if result != nil {
		data, merr := json.Marshal(result)
		if merr != nil {
			respond(Response{ID: req.ID, Error: "result marshal failed"})
			return
		}
		raw = data
	}
	respond(Response{ID: req.ID, Result: raw})
}

// marshalEvent serializes a ServiceEvent for the result field.
func marshalEvent(event ServiceEvent) json.RawMessage {
	data, err := json.Marshal(event)
	if err != nil {
		return json.RawMessage(`{"error":"marshal failed"}`)
	}
	return data
}

func splitMethod(method string) (string, string) {
	for i := 0; i < len(method); i++ {
		if method[i] == '.' {
			return method[:i], method[i+1:]
		}
	}
	return "", method
}

func contains(list []string, item string) bool {
	for _, v := range list {
		if v == item {
			return true
		}
	}
	return false
}
